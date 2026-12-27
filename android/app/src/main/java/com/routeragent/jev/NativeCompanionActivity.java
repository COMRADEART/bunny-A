package com.routeragent.jev;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.os.Build;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.DateFormat;
import java.util.Date;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;

/** Native Android companion: supervises the workstation over HTTPS. No consequential approval or shell authority. */
public final class NativeCompanionActivity extends Activity {
    // E3-A: the resolved device-local appearance feeds every tint on this screen. It is kept on this device only and
    // never reaches the workstation; nothing here is read by any authorization path.
    private int BG, PANEL, ELEVATED, FG, MUTED, ACCENT, WARN, DANGER, SUCCESS;
    private int rimStroke, washWarn, washAccent, washDanger, navBg;
    private CompanionAppearance appearance = CompanionAppearance.DEFAULT;
    private CompanionAppearance.Palette palette = CompanionAppearance.Palette.GRAPHITE;

    // Reads, commands, and real-time SSE stream run on separate threads so Stop never waits behind a state request.
    private final ExecutorService reads=Executors.newSingleThreadExecutor();
    private final ExecutorService commands=Executors.newSingleThreadExecutor();
    private final ExecutorService streamExec=Executors.newSingleThreadExecutor();
    private volatile boolean streamLive=false;
    private volatile boolean streamActive=false;
    private volatile HttpsURLConnection activeStreamConn=null;
    private long lastLatencyMs=-1;
    private int streamFailures=0;
    private final Runnable restartStream=new Runnable() { @Override public void run() { startEventStream(); } };
    private final Handler main=new Handler(Looper.getMainLooper());
    private final NativeCompanionClient client=new NativeCompanionClient();
    private LinearLayout root;
    private NativeSessionStore store;
    private NativeSessionStore.Session session;
    private volatile boolean destroyed;

    private boolean started, pollInFlight;
    private final PollPolicy policy=new PollPolicy();
    private int failures;
    private HostExchange.Failure lastFailure;
    private long lastSyncAt, nextRetryAt;
    private JSONObject snapshot;
    private String renderedSignature="";
    private TextView statusView;

    private int activeTab=0; // 0 = Tasks, 1 = Chat, 2 = SkyDrive, 3 = System
    // Process-wide so a rotated or recreated screen keeps every message's state; open messages are also stored (ChatTurn.encode).
    private static ChatTurn.Book chat;
    private SharedPreferences chatStore;
    private String chatDraft="";
    private String skyDrivePath="";
    private String skyDriveSelectedFile="";
    private String skyDriveSelectedSha="";
    private String skyDriveFileContent="";
    private boolean skyDriveShowTrash=false;
    private JSONArray skyDriveEntries=new JSONArray();
    private JSONArray skyDriveTrash=new JSONArray();

    private final Runnable poll=new Runnable() { @Override public void run() { pollNow(); } };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state); store=new NativeSessionStore(this);
        // Targeting API 36, onBackPressed is no longer called on Android 13+: back arrives through this callback.
        if(Build.VERSION.SDK_INT>=33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        // Rotation recreates the screen: keep the open tab and the unsent draft.
        if(state!=null) { activeTab=state.getInt("tab",0); chatDraft=state.getString("draft",""); }
        chatStore=getSharedPreferences("native_chat_v1",MODE_PRIVATE);
        // A new process restores open messages from storage; a recreated screen keeps the live ones. Either way a send
        // started by an earlier screen can no longer report here, so it becomes "outcome unknown" (Book.interrupted).
        if(chat==null) chat=ChatTurn.Book.decode(chatStore.getString("turns",null)); else chat.interrupted();
        saveChat();
        applyAppearance();
        root=new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); root.setBackground(backdropDrawable());
        root.setOnApplyWindowInsetsListener((view,insets) -> {
            if(Build.VERSION.SDK_INT>=30) Insets30.apply(view,insets);
            else view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        if(Build.VERSION.SDK_INT>=30) getWindow().setDecorFitsSystemWindows(false);
        setContentView(root);
        loading("Connecting securely to workstation…");
        reads.execute(() -> {
            try {
                NativeSessionStore.Session saved=store.load();
                post(() -> { session=saved; if(saved==null) pairing(null); else { schedulePoll(0); reconcileOpen(); } });
            } catch(Exception e) {
                post(() -> pairing("This phone could not unlock its protected session (Android Keystore). Revoke the old device on Windows, then pair again."));
            }
        });
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); out.putInt("tab",activeTab); out.putString("draft",chatDraft); }
    @Override protected void onStart() { super.onStart(); started=true; if(session!=null) { schedulePoll(0); startEventStream(); reconcileOpen(); } }
    @Override protected void onStop() { started=false; main.removeCallbacks(poll); stopEventStream(); super.onStop(); }
    @Override protected void onDestroy() {
        destroyed=true;
        stopEventStream();
        main.removeCallbacksAndMessages(null);
        reads.shutdownNow();
        commands.shutdownNow();
        streamExec.shutdownNow();
        super.onDestroy();
    }

    private static final class Insets30 {
        static void apply(View view,WindowInsets insets) {
            // The keyboard is an inset too: with edge-to-edge drawing, adjustResize alone does not lift the input row.
            android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
        }
    }

    // ==========================================
    // APPEARANCE (E3-A: the phone keeps its own look on this device; never the workstation's, never authority-bearing)
    // ==========================================

    /** The stored row, or the factory default when nothing is saved or the row is damaged/foreign. */
    private CompanionAppearance appearanceStored() {
        return CompanionAppearance.parse(getSharedPreferences(CompanionAppearance.PREF_FILE, MODE_PRIVATE).getString(CompanionAppearance.PREF_KEY, null));
    }

    /** "System" follows this phone's own dark mode; light and dark are explicit. */
    private boolean darkNow() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private void applyAppearance() {
        appearance = appearanceStored();
        boolean dark = darkNow();
        palette = dark ? CompanionAppearance.Palette.GRAPHITE : CompanionAppearance.Palette.SILVER;
        int intensity = appearance.glassIntensity();
        BG = palette.page;
        // Panels are glass (the workstation's own translucency) carrying the intensity's clear term. The committed
        // phone was a single opaque dark look; this phase gives it the two glass appearances (disclosed in the PR).
        PANEL = CompanionAppearance.panelWithClear(palette.panel, intensity);
        ELEVATED = palette.elevated;
        FG = palette.fg;
        MUTED = palette.muted;
        ACCENT = palette.accent;
        WARN = palette.warn;
        DANGER = palette.danger;
        SUCCESS = palette.success;
        rimStroke = CompanionAppearance.rimStroke(intensity, palette.rim);
        washWarn = palette.washWarn;
        washAccent = palette.washAccent;
        washDanger = palette.washDanger;
        navBg = palette.panelSolid;
    }

    /** Persists the whole row (schema included, so a future version can migrate), then re-resolves the look. */
    private void saveAppearance(CompanionAppearance value) {
        appearance = value;
        getSharedPreferences(CompanionAppearance.PREF_FILE, MODE_PRIVATE)
                .edit()
                .putString(CompanionAppearance.PREF_KEY,
                        "{\"schema\":\"" + CompanionAppearance.SCHEMA + "\",\"variant\":\"" + value.variant()
                                + "\",\"glassIntensity\":" + value.glassIntensity() + "}")
                .apply();
        applyAppearance();
    }

    private void appearanceSection(LinearLayout body) {
        LinearLayout looks=new LinearLayout(this);
        looks.setOrientation(LinearLayout.VERTICAL);
        looks.setBackground(surface(PANEL, 10));
        looks.setPadding(dp(14), dp(12), dp(14), dp(14));
        TextView heading=text("Appearance (this device)", 15, FG);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        if(Build.VERSION.SDK_INT>=28) heading.setAccessibilityHeading(true);
        looks.addView(heading);
        looks.addView(text("This phone's look, kept on this device. It never changes the workstation's theme.", 12, MUTED));

        LinearLayout variants=new LinearLayout(this);
        variants.setOrientation(LinearLayout.HORIZONTAL);
        String[] names= {"system","light","dark"};
        String[] labels= {"System","Light","Dark"};
        for (int i=0;i<3;i++) {
            final String name=names[i];
            boolean chosen=appearance.variant().equals(name);
            Button choice=new Button(this);
            choice.setText(labels[i]);
            choice.setAllCaps(false);
            choice.setMinHeight(dp(48));
            choice.setTextSize(13);
            choice.setTextColor(chosen?palette.onAccent:FG);
            choice.setBackground(surface(chosen?ACCENT:Color.TRANSPARENT, 8));
            choice.setSelected(chosen);
            choice.setContentDescription("Appearance " + labels[i] + ("system".equals(name) ? ", follows this phone's dark mode" : "") + (chosen ? ", selected" : ""));
            choice.setOnClickListener(v -> {
                if(!appearance.variant().equals(name)) {
                    saveAppearance(CompanionAppearance.of(name, appearance.glassIntensity()));
                    renderCurrentTab(true);
                }
            });
            variants.addView(choice, new LinearLayout.LayoutParams(0, -2, 1f));
        }
        add(looks, variants, 10);

        TextView label=text("Glass intensity  ·  rim, panel clearness, reflection strength. It is not a blur control; blur is unchanged.", 12, FG);
        add(looks, label, 12);
        final TextView live=text(appearance.glassIntensity() + "%", 13, ACCENT);
        SeekBar seek=new SeekBar(this);
        seek.setMax(100);
        seek.setProgress(appearance.glassIntensity());
        seek.setContentDescription("Glass intensity " + appearance.glassIntensity() + " percent of 100");
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar, int value, boolean fromUser) {
                int bounded=Math.max(0,Math.min(100,value));
                live.setText(bounded + "%");
                bar.setContentDescription("Glass intensity " + bounded + " percent of 100");
            }
            @Override public void onStartTrackingTouch(SeekBar bar) {}
            // Commit on release only: one row write per adjustment, like the workstation slider.
            @Override public void onStopTrackingTouch(SeekBar bar) {
                int value=Math.max(0,Math.min(100,bar.getProgress()));
                if(value!=appearance.glassIntensity()) {
                    CompanionAppearance next=CompanionAppearance.of(appearance.variant(), value);
                    if(next!=null) { saveAppearance(next); renderCurrentTab(true); }
                }
            }
        });
        add(looks, seek, 6);
        add(looks, live, 2);
        add(body, looks, 14);
    }

    // ==========================================
    // REAL-TIME SSE STREAM (with PollPolicy fallback)
    // ==========================================

    private void stopEventStream() {
        streamActive=false;
        streamLive=false;
        main.removeCallbacks(restartStream);
        final HttpsURLConnection conn=activeStreamConn;
        activeStreamConn=null;
        if(conn!=null) {
            Thread t=new Thread(() -> { try { conn.disconnect(); } catch(Exception ignored) {} });
            t.setDaemon(true);
            t.start();
        }
    }

    private void startEventStream() {
        if(!started || session==null || destroyed || streamActive) return;
        main.removeCallbacks(restartStream);
        streamActive=true;
        final NativeSessionStore.Session asked=session;
        final long after=snapshot==null ? 0L : snapshot.optLong("cursor",0L);
        streamExec.execute(() -> {
            HttpsURLConnection conn=null;
            try {
                conn=client.openEventStream(asked,after);
                activeStreamConn=conn;
                BufferedReader reader=new BufferedReader(new InputStreamReader(conn.getInputStream(),StandardCharsets.UTF_8));
                SseLineParser parser=new SseLineParser();
                String line;
                while(streamActive && started && !destroyed && (line=reader.readLine())!=null) {
                    int signal=parser.feedLine(line);
                    if(signal==SseLineParser.READY) {
                        streamFailures=0;
                        streamLive=true;
                        post(() -> { if(statusView!=null) statusView.setText(statusLine()); schedulePoll(120); });
                    } else if(signal==SseLineParser.HEARTBEAT) {
                        streamFailures=0;
                        streamLive=true;
                    } else if(signal==SseLineParser.INVALIDATE) {
                        post(() -> schedulePoll(120));
                    }
                }
            } catch(Exception e) {
                if(streamActive && started && !destroyed && asked==session) {
                    if(e instanceof HostExchange.Failure) {
                        final HostExchange.Failure f=(HostExchange.Failure) e;
                        int k=f.kind;
                        if(k==HostExchange.Failure.AUTH || k==HostExchange.Failure.IDENTITY) {
                            post(() -> { lastFailure=f; offline(); });
                            return;
                        }
                    }
                    streamFailures++;
                }
            } finally {
                streamLive=false;
                streamActive=false;
                if(activeStreamConn==conn) activeStreamConn=null;
                if(conn!=null) { try { conn.disconnect(); } catch(Exception ignored) {} }
            }
            if(started && session==asked && !destroyed) {
                long delay=PollPolicy.backoff(Math.max(1,streamFailures),0);
                main.postDelayed(restartStream,delay);
                post(() -> { if(statusView!=null) statusView.setText(statusLine()); });
            }
        });
    }

    // ==========================================
    // POLLING (fast fallback + canonical snapshots)
    // ==========================================

    private long pollInterval() { return streamLive ? 25000L : PollPolicy.interval(chat.following(), activeTab==0); }

    private void schedulePoll(long delayMs) {
        main.removeCallbacks(poll);
        if(started && session!=null && !destroyed) main.postDelayed(poll,delayMs);
    }

    private void pollNow() {
        if(!started || session==null || pollInFlight || destroyed) return;
        pollInFlight=true;
        final int generation=policy.issue();
        final NativeSessionStore.Session asked=session;
        reads.execute(() -> {
            long start=System.currentTimeMillis();
            try {
                JSONObject fresh=client.state(asked);
                long rtt=Math.max(0L,System.currentTimeMillis()-start);
                post(() -> { lastLatencyMs=rtt; onSnapshot(generation,asked,fresh); });
            } catch(Exception e) {
                post(() -> onPollFailed(generation,asked,e));
            }
        });
    }

    private void onSnapshot(int generation, NativeSessionStore.Session asked, JSONObject fresh) {
        pollInFlight=false;
        // A response for an earlier session or older than one already shown never overwrites newer state.
        if(asked!=session || !policy.accept(generation)) { schedulePoll(pollInterval()); return; }
        boolean recovered=failures>0;
        failures=0; lastFailure=null; lastSyncAt=System.currentTimeMillis();
        snapshot=fresh;
        trackChat();
        // Reachable again: an open message is checked once against the Host's record, never re-sent.
        if(recovered) reconcileOpen();
        renderCurrentTab(false);
        if(statusView!=null) statusView.setText(statusLine());
        schedulePoll(pollInterval());
    }

    private void onPollFailed(int generation, NativeSessionStore.Session asked, Exception e) {
        pollInFlight=false;
        if(asked!=session) return;
        lastFailure=e instanceof HostExchange.Failure ? (HostExchange.Failure) e
                : new HostExchange.Failure(HostExchange.Failure.NETWORK,"The workstation could not be reached.",null,0);
        if(lastFailure.kind==HostExchange.Failure.AUTH || lastFailure.kind==HostExchange.Failure.IDENTITY) {
            // No retry loop: the credential or the Host identity is no longer valid for this phone.
            offline();
            return;
        }
        failures++;
        long delay=PollPolicy.backoff(failures, lastFailure.kind==HostExchange.Failure.RATE_LIMITED ? lastFailure.retryAfterMs : 0);
        nextRetryAt=System.currentTimeMillis()+delay;
        if(snapshot==null) offline(); else renderCurrentTab(true);
        schedulePoll(delay);
    }

    private String epoch() {
        JSONObject identity=snapshot==null ? null : snapshot.optJSONObject("hostIdentity");
        return identity==null ? null : identity.optString("epoch",null);
    }

    interface Done { void ok(JSONObject result); }
    interface Failed { void failed(Exception e); }

    /** One command, never retried. Refusals are shown as the Host worded them. */
    private void runCommand(String action, JSONObject data, Done done) { runCommand(action,data,UUID.randomUUID().toString(),epoch(),done,null); }

    /** With failed set, the caller shows the outcome (chat does, on the message itself); otherwise a dialog does. */
    private void runCommand(String action, JSONObject data, String operationId, String epoch, Done done, Failed failed) {
        if(session==null) return;
        final NativeSessionStore.Session asked=session;
        commands.execute(() -> {
            try {
                JSONObject result=client.command(asked,epoch,action,data,operationId);
                post(() -> { if(done!=null) done.ok(result); schedulePoll(0); });
            } catch(Exception e) {
                post(() -> {
                    if(failed!=null) failed.failed(e);
                    if(e instanceof HostExchange.Failure && ((HostExchange.Failure) e).kind==HostExchange.Failure.AUTH) { lastFailure=(HostExchange.Failure) e; offline(); return; }
                    if(failed==null) {
                        int kind=e instanceof HostExchange.Failure ? ((HostExchange.Failure) e).kind : 0;
                        // Only a Host refusal or a send that never left the phone is "not done"; the rest stay open.
                        String title=kind==HostExchange.Failure.OUTCOME_UNKNOWN ? "Outcome unknown" : kind==HostExchange.Failure.FAILED ? "Failed, may have partly applied" : "Not done";
                        new AlertDialog.Builder(this).setTitle(title).setMessage(e instanceof HostExchange.Failure ? e.getMessage() : "The request failed.").setPositiveButton("OK",null).show();
                    }
                    schedulePoll(0);
                });
            }
        });
    }

    // ==========================================
    // LIQUID GLASS VIEW HELPERS & THINKING ORB
    // ==========================================

    private int dp(int value) {return Math.round(value*getResources().getDisplayMetrics().density);}

    private Drawable backdropDrawable() {
        int topTint = darkNow() ? Color.argb(255, 13, 18, 32) : Color.argb(255, 234, 239, 248);
        int bottomTint = darkNow() ? Color.argb(255, 8, 12, 22) : BG;
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{ topTint, BG, bottomTint });
        return bg;
    }

    private Drawable surface(int color) {return surface(color, 14);}
    private Drawable surface(int color, int radiusDp) {
        int r = dp(radiusDp);
        GradientDrawable base = new GradientDrawable();
        base.setColor(color);
        base.setCornerRadius(r);
        // E3-A: the glass edge - a 1 dp rim whose strength is the intensity's own rim term. Never a blur change.
        base.setStroke(dp(1), rimStroke);

        if (color == Color.TRANSPARENT) return base;

        // Top specular sheen layer for smoked liquid glass depth
        int sheenAlpha = darkNow() ? 24 : 72;
        GradientDrawable sheen = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{ Color.argb(sheenAlpha, 255, 255, 255), Color.TRANSPARENT, Color.TRANSPARENT }
        );
        sheen.setCornerRadius(r);
        LayerDrawable layered = new LayerDrawable(new Drawable[]{ base, sheen });
        layered.setLayerInset(1, dp(1), dp(1), dp(1), dp(1));
        return layered;
    }

    private Drawable interactiveSurface(int color, int radiusDp) {
        Drawable content = surface(color, radiusDp);
        if (Build.VERSION.SDK_INT >= 21) {
            int rippleColor = Color.argb(48, Color.red(ACCENT), Color.green(ACCENT), Color.blue(ACCENT));
            return new RippleDrawable(ColorStateList.valueOf(rippleColor), content, null);
        }
        return content;
    }

    /** Monochrome Canvas 2D orbiting activity indicator (thinking-orbs skill) with zero dependencies. */
    private static final class ThinkingOrbView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final int inkColor;
        private long startMs = System.currentTimeMillis();
        private boolean running = false;
        private final Runnable frame = new Runnable() {
            @Override public void run() {
                if (!running) return;
                invalidate();
                postDelayed(this, 33);
            }
        };

        ThinkingOrbView(android.content.Context ctx, int color) {
            super(ctx);
            this.inkColor = color;
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        @Override protected void onAttachedToWindow() {
            super.onAttachedToWindow();
            running = true;
            startMs = System.currentTimeMillis();
            post(frame);
        }

        @Override protected void onDetachedFromWindow() {
            running = false;
            removeCallbacks(frame);
            super.onDetachedFromWindow();
        }

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth();
            float h = getHeight();
            if (w <= 0 || h <= 0) return;
            float cx = w * 0.5f;
            float cy = h * 0.5f;
            float radius = Math.min(w, h) * 0.36f;
            double t = (System.currentTimeMillis() - startMs) / 1000.0;
            int n = 7;
            float baseR = Math.max(2f, Math.min(w, h) * 0.075f);
            int rCol = Color.red(inkColor), gCol = Color.green(inkColor), bCol = Color.blue(inkColor);
            for (int i = 0; i < n; i++) {
                float ring = (i % 2 == 0) ? 1.0f : 0.62f;
                double tilt = (i % 2 == 0) ? 0.55 : -0.68;
                double a = (i / (double) n) * Math.PI * 2.0 + t * ((i % 2 == 0) ? 1.55 : -2.05);
                double x0 = Math.cos(a) * radius * ring;
                double y0 = Math.sin(a) * radius * ring * 0.46;
                float x = cx + (float) (x0 * Math.cos(tilt) - y0 * Math.sin(tilt));
                float y = cy + (float) (x0 * Math.sin(tilt) + y0 * Math.cos(tilt));
                double depth = (Math.sin(a) + 1.0) * 0.5;
                paint.setColor(Color.argb((int) (255 * (0.28 + depth * 0.68)), rCol, gCol, bCol));
                canvas.drawCircle(x, y, baseR * (float) (0.72 + depth * 0.42), paint);
            }
        }
    }

    private TextView text(String value,int size,int color) {
        TextView v=new TextView(this);
        v.setText(value);
        v.setTextSize(size);
        v.setTextColor(color);
        v.setLineSpacing(dp(3),1.05f);
        return v;
    }

    private TextView monoText(String value, int size, int color) {
        TextView v = text(value, size, color);
        v.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        return v;
    }

    private void add(LinearLayout parent,View child,int top) {
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);
        p.topMargin=dp(top);
        parent.addView(child,p);
    }

    private Button button(String label,boolean primary,View.OnClickListener action) {
        Button b=new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setMinHeight(dp(48));
        b.setTextSize(15);
        b.setTypeface(Typeface.DEFAULT, primary ? Typeface.BOLD : Typeface.NORMAL);
        b.setTextColor(primary?palette.onAccent:FG);
        b.setBackground(interactiveSurface(primary?ACCENT:PANEL, 12));
        if (Build.VERSION.SDK_INT >= 21) b.setElevation(primary ? dp(3) : dp(1));
        b.setOnClickListener(action);
        return b;
    }

    private void post(Runnable action) {
        main.post(() -> {if(!destroyed && !isFinishing()) action.run();});
    }

    private ScrollView scroll;

    private LinearLayout page(String heading) {
        root.removeAllViews();
        root.setBackground(backdropDrawable());
        statusView=null;
        scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout body=new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(20),dp(24),dp(20),dp(24));

        add(body,monoText("BUNNY A  ·  COMPANION INSTRUMENT",10,MUTED),0);
        TextView title=text(heading,26,FG);
        title.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        if(Build.VERSION.SDK_INT>=28) title.setAccessibilityHeading(true);
        add(body,title,10);

        scroll.addView(body);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1f));
        if(session!=null && snapshot!=null) root.addView(createBottomNavigation(), new LinearLayout.LayoutParams(-1, -2));
        return body;
    }

    private View createBottomNavigation() {
        LinearLayout outer = new LinearLayout(this);
        outer.setOrientation(LinearLayout.VERTICAL);
        outer.setPadding(dp(12), dp(8), dp(12), dp(10));
        outer.setBackgroundColor(Color.TRANSPARENT);

        LinearLayout nav=new LinearLayout(this);
        nav.setOrientation(LinearLayout.HORIZONTAL);
        nav.setBackground(surface(navBg, 18));
        nav.setPadding(dp(6), dp(6), dp(6), dp(6));
        if (Build.VERSION.SDK_INT >= 21) nav.setElevation(dp(8));
        nav.addView(createNavItem("Tasks", "Tasks", 0), new LinearLayout.LayoutParams(0, dp(48), 1f));
        nav.addView(createNavItem("Chat", "Chat", 1), new LinearLayout.LayoutParams(0, dp(48), 1f));
        nav.addView(createNavItem("Drive", "SkyDrive", 2), new LinearLayout.LayoutParams(0, dp(48), 1f));
        nav.addView(createNavItem("System", "System", 3), new LinearLayout.LayoutParams(0, dp(48), 1f));
        outer.addView(nav, new LinearLayout.LayoutParams(-1, -2));
        return outer;
    }

    private Button createNavItem(String label, String name, int index) {
        Button b=new Button(this);
        boolean selected=activeTab==index;
        b.setText(selected ? "● " + label : label);
        b.setAllCaps(false);
        b.setTextSize(13);
        b.setTypeface(Typeface.DEFAULT, selected ? Typeface.BOLD : Typeface.NORMAL);
        b.setTextColor(selected ? FG : MUTED);
        b.setBackground(interactiveSurface(selected ? washAccent : Color.TRANSPARENT, 13));
        b.setSelected(selected);
        b.setContentDescription(name + " tab" + (selected ? ", selected" : ""));
        b.setOnClickListener(v -> { activeTab=index; renderCurrentTab(true); schedulePoll(0); });
        return b;
    }

    private void loading(String message) {
        LinearLayout body=page("Bunny A");
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(android.view.Gravity.CENTER_VERTICAL);
        row.setBackground(surface(PANEL, 14));
        row.setPadding(dp(14), dp(14), dp(14), dp(14));
        ThinkingOrbView orb = new ThinkingOrbView(this, FG);
        LinearLayout.LayoutParams op = new LinearLayout.LayoutParams(dp(22), dp(22));
        op.rightMargin = dp(12);
        row.addView(orb, op);
        row.addView(text(message, 15, MUTED));
        add(body, row, 18);
    }

    private void secure(boolean on) {
        // The one-time pairing code is a secret for its ten minutes: keep it out of screenshots and the task switcher.
        if(on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    // ==========================================
    // PAIRING
    // ==========================================

    private void pairing(String error) {
        main.removeCallbacks(poll);
        stopEventStream();
        snapshot=null;
        secure(true);
        LinearLayout body=page("Pair with Workstation");
        add(body,text("Enter the HTTPS address and one-time code from Bunny on your computer, or paste an invite. Scanning the QR code opens your browser and pairs the browser, not this app. Credentials stay protected in Android Keystore.",14,MUTED),10);
        if(error!=null) banner(body,"Pairing notice",error,WARN,washWarn);

        final TextView inviteBanner=text("",12,SUCCESS);
        inviteBanner.setVisibility(View.GONE);
        inviteBanner.setBackground(surface(washAccent,8));
        inviteBanner.setPadding(dp(12),dp(8),dp(12),dp(8));

        LinearLayout formCard=new LinearLayout(this);
        formCard.setOrientation(LinearLayout.VERTICAL);
        formCard.setBackground(surface(PANEL,14));
        formCard.setPadding(dp(14),dp(14),dp(14),dp(14));

        formCard.addView(text("Workstation HTTPS Gateway Address",13,FG));
        EditText address=new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        address.setTextColor(FG);
        address.setHintTextColor(MUTED);
        address.setHint("https://your-workstation.example");
        address.setPadding(dp(14),dp(12),dp(14),dp(12));
        address.setMinHeight(dp(48));
        address.setBackground(surface(ELEVATED,10));
        address.setContentDescription("Workstation HTTPS address");
        // The WebView build saved this address; reuse it once so an upgraded phone does not retype it.
        address.setText(getSharedPreferences("MainActivity",MODE_PRIVATE).getString("server_url",""));
        add(formCard,address,6);

        add(formCard,text("One-Time 10-Minute Pairing Code",13,FG),16);
        EditText code=new EditText(this);
        code.setSingleLine(true);
        code.setSaveEnabled(false);
        code.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS|InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        code.setTextColor(FG);
        code.setHintTextColor(MUTED);
        code.setHint("Code shown on Workstation");
        code.setPadding(dp(14),dp(12),dp(14),dp(12));
        code.setMinHeight(dp(48));
        code.setBackground(surface(ELEVATED,10));
        code.setContentDescription("One-time pairing code");
        add(formCard,code,6);

        // Auto-split pasted full invite URLs inside the address field without auto-submitting.
        final boolean[] applyingInvite={false};
        address.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            @Override public void onTextChanged(CharSequence s,int start,int before,int count) {}
            @Override public void afterTextChanged(Editable s) {
                if(applyingInvite[0] || s==null) return;
                String val=s.toString();
                if(val.contains("://") && (val.contains("#") || val.contains("\n"))) {
                    PairingInvite.Parsed parsed=PairingInvite.parse(val);
                    if(parsed!=null) {
                        applyingInvite[0]=true;
                        address.setText(parsed.origin);
                        address.setSelection(parsed.origin.length());
                        code.setText(parsed.code);
                        inviteBanner.setText("Invite loaded for " + parsed.origin + " — review and tap Pair Securely.");
                        inviteBanner.setVisibility(View.VISIBLE);
                        applyingInvite[0]=false;
                    }
                }
            }
        });

        add(body,button("Paste Pairing Invite",false,v -> {
            ClipboardManager cm=(ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            ClipData clip=cm==null ? null : cm.getPrimaryClip();
            if(clip==null || clip.getItemCount()==0) {
                inviteBanner.setTextColor(WARN);
                inviteBanner.setText("Clipboard is empty.");
                inviteBanner.setVisibility(View.VISIBLE);
                return;
            }
            CharSequence raw=clip.getItemAt(0).coerceToText(this);
            PairingInvite.Parsed parsed=PairingInvite.parse(raw==null ? "" : raw.toString());
            if(parsed==null) {
                inviteBanner.setTextColor(WARN);
                inviteBanner.setText("Clipboard did not contain a valid Bunny A invite.");
                inviteBanner.setVisibility(View.VISIBLE);
                return;
            }
            applyingInvite[0]=true;
            address.setText(parsed.origin);
            code.setText(parsed.code);
            applyingInvite[0]=false;
            inviteBanner.setTextColor(SUCCESS);
            inviteBanner.setText("Invite loaded for " + parsed.origin + " — review and tap Pair Securely.");
            inviteBanner.setVisibility(View.VISIBLE);
        }),14);
        add(body,inviteBanner,10);
        add(body,formCard,14);

        add(body,button("Pair Securely",true,v -> {
            final String origin=address.getText().toString(), pairingCode=code.getText().toString().trim();
            if(pairingCode.isEmpty()){code.setError("Enter the one-time pairing code.");return;}
            try {ServerAddress.normalize(origin);} catch(IllegalArgumentException ex){address.setError(ex.getMessage());return;}
            loading("Verifying pairing with workstation…");
            reads.execute(() -> {
                try {
                    NativeSessionStore.Session paired=client.pair(origin,pairingCode,"Bunny Android Native Companion");
                    store.save(paired);
                    post(() -> { secure(false); session=paired; activeTab=0; schedulePoll(0); startEventStream(); loading("Paired. Loading workstation state…"); });
                } catch(HostExchange.Failure f) {
                    post(() -> pairing(f.kind==HostExchange.Failure.NETWORK ? "The workstation could not be reached. Check the address and that it is running." : f.getMessage()));
                } catch(Exception ex){
                    post(() -> pairing("Pairing failed. Check the address, that the workstation is running, and that the code is fresh."));
                }
            });
        }),18);
        add(body,button("Close",false,v -> finish()),12);
    }

    // ==========================================
    // RENDERING
    // ==========================================

    private String transportLabel() {
        if(lastFailure!=null) return "Reconnecting";
        return streamLive ? "Live SSE" : "HTTPS Poll";
    }

    private String statusLine() {
        if(lastFailure!=null) {
            long wait=Math.max(0,(nextRetryAt-System.currentTimeMillis())/1000);
            return "[Offline] " + lastFailure.getMessage() + " Data from " + DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(lastSyncAt)) + "; retrying in " + wait + " s.";
        }
        String lat=lastLatencyMs>=0 ? " · " + lastLatencyMs + " ms" : "";
        return transportLabel() + lat + " · Updated " + DateFormat.getTimeInstance(DateFormat.MEDIUM).format(new Date(lastSyncAt));
    }

    /** Rebuilds the tab only when what it shows changed, so polling does not reset scrolling or typing. */
    private void renderCurrentTab(boolean force) {
        if(snapshot==null) { if(session!=null) loading("Connecting securely to workstation…"); return; }
        String signature=activeTab + "|" + (lastFailure==null ? "" : lastFailure.getMessage()) + "|" + chat.signature().hashCode() + "|" +
                (activeTab==1 ? "" : (String.valueOf(snapshot.optJSONObject("persistentTasks")) + snapshot.optJSONObject("missions") + snapshot.optJSONObject("hostIdentity") + snapshot.optJSONArray("tasks")).hashCode());
        if(!force && signature.equals(renderedSignature)) return;
        renderedSignature=signature;
        secure(false);
        switch (activeTab) {
            case 0: showTasksTab(); break;
            case 1: showChatTab(); break;
            case 2: showSkyDriveTab(); break;
            default: showSystemTab(); break;
        }
    }

    private void banner(LinearLayout body, String title, String detail, int color, int background) {
        LinearLayout box=new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackground(surface(background, 8));
        box.setPadding(dp(12), dp(10), dp(12), dp(10));
        box.addView(text(title, 13, color));
        if(detail!=null) box.addView(text(detail, 12, MUTED));
        add(body, box, 12);
    }

    private Button smallButton(String label, int color, View.OnClickListener action) {
        Button b=new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(13);
        b.setMinHeight(dp(48));
        b.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        b.setTextColor(color);
        int bg = (color == DANGER) ? washDanger : (color == WARN ? washWarn : washAccent);
        b.setBackground(interactiveSurface(bg, 10));
        b.setOnClickListener(action);
        return b;
    }

    private void confirmStop(String title, String action, JSONObject data) {
        new AlertDialog.Builder(this).setTitle("Stop “" + title + "”?").setMessage("The workstation stops this work. It cannot be resumed from the phone.")
                .setNegativeButton("Keep running", null).setPositiveButton("Stop", (d, w) -> runCommand(action, data, null)).show();
    }

    private void showTasksTab() {
        LinearLayout body=page("Supervised Work");
        statusView=monoText(statusLine(), 11, lastFailure==null ? MUTED : WARN);
        add(body, statusView, 6);
        banner(body, "WORKSTATION AUTHORITY", "Approvals, file changes and tools are decided on your desktop workstation. This phone can watch and stop work.", WARN, washWarn);
        showFreeMesh(body);

        int approvals=0;
        JSONArray missions=snapshot.optJSONObject("missions")==null ? null : snapshot.optJSONObject("missions").optJSONArray("missions");
        JSONArray tasks=snapshot.optJSONObject("persistentTasks")==null ? null : snapshot.optJSONObject("persistentTasks").optJSONArray("tasks");
        int shown=0;
        for(int i=0; missions!=null && i<Math.min(missions.length(),30); i++) {
            JSONObject m=missions.optJSONObject(i);
            if(m==null) continue;
            String state=m.optString("state","unknown");
            if("waiting_for_approval".equals(state)) approvals++;
            JSONObject progress=m.optJSONObject("progress");
            String detail="Mission · " + state.replace('_',' ') + (progress!=null ? " · " + progress.optInt("completed") + "/" + progress.optInt("total") + " steps done" : "");
            boolean stoppable="planning".equals(state) || "running".equals(state) || "ready".equals(state) || "waiting_for_user".equals(state) || "verifying".equals(state) || "waiting_for_approval".equals(state);
            addCard(body, m.optString("title","Mission"), detail, stoppable ? "mission.stop" : null, m.optString("id"));
            shown++;
        }
        for(int i=0; tasks!=null && i<Math.min(tasks.length(),30); i++) {
            JSONObject t=tasks.optJSONObject(i);
            if(t==null) continue;
            if(t.optBoolean("corrupt")) { addCard(body, "Unreadable task record", "Needs attention on Windows", null, null); shown++; continue; }
            String state=t.optString("state","UNKNOWN");
            if(t.optJSONObject("pendingAction")!=null) approvals++;
            JSONObject progress=t.optJSONObject("progress");
            String detail="Task · " + t.optString("truthState", state) + (progress!=null ? " · " + progress.optInt("done") + "/" + progress.optInt("total") + " steps" : "");
            boolean stoppable="VALIDATED".equals(state) || "QUEUED".equals(state) || "RUNNING".equals(state) || "PAUSED".equals(state) || "RESUMING".equals(state) || "AWAITING_APPROVAL".equals(state);
            addCard(body, t.optString("title","Task"), detail, stoppable ? "ptask.cancel" : null, t.optString("id"));
            shown++;
        }
        // Chat tasks (this projection's active and recent ones), so a message with an unknown outcome can be looked up here.
        JSONArray chats=snapshot.optJSONArray("tasks");
        for(int i=0; chats!=null && i<Math.min(chats.length(),15); i++) {
            JSONObject t=chats.optJSONObject(i);
            if(t==null) continue;
            String state=t.optString("state","unknown");
            if("waiting_for_approval".equals(state)) approvals++;
            String prompt=t.optString("prompt","Chat");
            String detail="Chat · " + state.replace('_',' ') + " · " + t.optString("provider","?") + " · " + t.optString("model","?") + " · " + DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(t.optLong("createdAt")));
            boolean stoppable=!"completed".equals(state) && !"failed".equals(state) && !"stopped".equals(state);
            addCard(body, prompt.length()>80 ? prompt.substring(0,80) + "…" : prompt, detail, stoppable ? "stop" : null, t.optString("id"));
            shown++;
        }
        // Bunny SkyDive quick launcher + active dives
        JSONObject sdObj = snapshot == null ? null : snapshot.optJSONObject("skydive");
        JSONArray dives = sdObj == null ? null : sdObj.optJSONArray("dives");
        LinearLayout diveBox = new LinearLayout(this);
        diveBox.setOrientation(LinearLayout.VERTICAL);
        diveBox.setBackground(surface(PANEL, 10));
        diveBox.setPadding(dp(12), dp(10), dp(12), dp(10));
        diveBox.addView(monoText("BUNNY SKYDIVE  ·  30K FT → 0 FT", 11, ACCENT));
        EditText diveInput = new EditText(this);
        diveInput.setSingleLine(true);
        diveInput.setTextColor(FG);
        diveInput.setHintTextColor(MUTED);
        diveInput.setHint("Topic to SkyDive into…");
        diveInput.setPadding(dp(10), dp(8), dp(10), dp(8));
        diveBox.addView(diveInput);
        diveBox.addView(smallButton("Launch SkyDive", ACCENT, v -> {
            String t = diveInput.getText().toString().trim();
            if (t.isEmpty()) return;
            try {
                runCommand("skydive.start", new JSONObject().put("topic", t).put("preset", "research").put("localOnly", true).put("saveToSkyDrive", true), r -> schedulePoll(0));
                diveInput.setText("");
            } catch (Exception ignored) {}
        }));
        add(body, diveBox, 10);
        for (int i = 0; dives != null && i < Math.min(dives.length(), 4); i++) {
            JSONObject d = dives.optJSONObject(i);
            if (d == null) continue;
            String st = d.optString("status", "unknown");
            String det = "SkyDive · " + d.optInt("altitude", 30000) + " ft · " + st.toUpperCase()
                    + " · " + d.optInt("completedTracks", 0) + "/" + d.optInt("trackCount", 0) + " tracks";
            addCard(body, "🪂 " + d.optString("topic", "SkyDive"), det, "running".equals(st) ? "skydive.cancel" : null, d.optString("id"));
            shown++;
        }

        if(approvals>0) banner(body, "⚖️ " + approvals + " waiting for approval", "Open Bunny A on Windows to review and decide.", ACCENT, washAccent);
        if(shown==0) add(body, text("No missions or tasks on the workstation.", 14, FG), 20);
        add(body, button("Refresh Now", true, v -> schedulePoll(0)), 20);
    }

    /** FreeMesh zero-cost status (read-only; confirmations and AUTO_FREE are owner actions on Windows). */
    private void showFreeMesh(LinearLayout body) {
        JSONObject mesh=snapshot.optJSONObject("freeMesh");
        if(mesh==null) return;
        JSONArray endpoints=mesh.optJSONArray("endpoints");
        int total=0, usable=0;
        for(int i=0; endpoints!=null && i<endpoints.length(); i++) {
            JSONObject e=endpoints.optJSONObject(i);
            if(e==null || e.optString("model","").isEmpty()) continue;
            total++;
            if(!"BLOCKED".equals(e.optString("zeroCost"))) usable++;
        }
        JSONObject totals=mesh.optJSONObject("totals");
        banner(body, "🆓 FreeMesh", FreeMeshSummary.summary(usable, total, "ready".equals(mesh.optString("localFallback")), totals==null ? 0 : totals.optLong("requestsToday")), MUTED, washAccent);
        for(int i=0; endpoints!=null && i<Math.min(endpoints.length(),12); i++) {
            JSONObject e=endpoints.optJSONObject(i);
            if(e==null || e.optString("model","").isEmpty()) continue;
            JSONObject q=e.optJSONObject("quota");
            Double headroom=q==null || q.isNull("headroom") || !q.has("headroom") ? null : q.optDouble("headroom");
            Long limit=q==null || q.isNull("dailyLimit") || !q.has("dailyLimit") ? null : q.optLong("dailyLimit");
            String reason=e.isNull("reason") ? null : e.optString("reason", null);
            addCard(body, e.optString("model"), FreeMeshSummary.row(e.optString("zeroCost"), reason, headroom, q==null ? 0 : q.optLong("requestsToday"), limit, q!=null && "published".equals(q.optString("dailyLimitSource"))), null, null);
        }
    }

    private void addCard(LinearLayout body, String title, String detail, String stopAction, String id) {
        LinearLayout card=new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(surface(PANEL, 10));
        card.setPadding(dp(14), dp(12), dp(14), dp(12));
        TextView titleView=text(title, 15, FG);
        titleView.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        card.addView(titleView);
        card.addView(text(detail, 12, MUTED));
        if(stopAction!=null && id!=null && !id.isEmpty()) {
            Button stop=smallButton("Stop", DANGER, v -> { try { confirmStop(title, stopAction, new JSONObject().put("id", id)); } catch(Exception ignored) {} });
            stop.setContentDescription("Stop " + title);
            LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-2, -2);
            lp.topMargin=dp(8);
            card.addView(stop, lp);
        }
        add(body, card, 10);
    }

    // ==========================================
    // CHAT
    // ==========================================

    /** Only ids, the Host, the epoch and proven states are stored; never the message text, a credential or a success. */
    private void saveChat() { chatStore.edit().putString("turns", chat.encode()).commit(); }

    private void chatChanged() {
        saveChat();
        if(activeTab==1) renderCurrentTab(false);
    }

    private static String str(JSONObject o, String key) { return o==null || o.isNull(key) ? null : o.optString(key, null); }
    private static int kindOf(Exception e) { return e instanceof HostExchange.Failure ? ((HostExchange.Failure) e).kind : 0; }

    /** Follows each acknowledged message's own task through the polled snapshot; nothing here blocks a thread. */
    private void trackChat() {
        String before=chat.signature();
        JSONArray tasks=snapshot.optJSONArray("tasks");
        long now=System.currentTimeMillis();
        for(ChatTurn turn : chat.turns) {
            if(!turn.following()) continue;
            JSONObject t=null;
            for(int i=0; tasks!=null && i<tasks.length(); i++) { JSONObject x=tasks.optJSONObject(i); if(x!=null && turn.taskId.equals(x.optString("id"))) { t=x; break; } }
            if(t==null) { turn.taskMissing(now); continue; }
            String state=t.optString("state","");
            turn.taskObserved(state, t.optString("provider","?"), t.optString("model","model"), t.optString("output",""), str(t,"error"), now);
            approveOnce(turn, state);
        }
        if(!before.equals(chat.signature())) saveChat();
    }

    /** The Host lets a phone launch only local, tool-free inference; anything else waits for Windows. Asked once per message. */
    private void approveOnce(ChatTurn turn, String taskState) {
        if(!"waiting_for_approval".equals(taskState) || turn.approveRequested || turn.taskId==null) return;
        turn.approveRequested=true;
        saveChat();
        try { runCommand("approve", new JSONObject().put("id", turn.taskId), null); } catch(Exception ignored) {}
    }

    private void sendChat(String prompt) {
        if(prompt.isEmpty() || session==null || chat.blocking()!=null) return;
        chatDraft="";
        // The operation id is chosen and stored before sending, so a lost answer can still be looked up by it.
        final ChatTurn turn=chat.start(prompt, UUID.randomUUID().toString(), session.hostId, epoch(), System.currentTimeMillis());
        chatChanged();
        JSONObject data;
        try { data=new JSONObject().put("prompt", prompt).put("mode", "fast"); }
        catch(Exception e) { turn.commandFailed(HostExchange.Failure.NETWORK, "The message could not be prepared. Nothing was sent."); chatChanged(); return; }
        runCommand("submit", data, turn.operationId, turn.epoch, res -> {
            JSONObject task=res.optJSONObject("task");
            turn.acknowledged(str(task,"id"), System.currentTimeMillis());
            if(task!=null) approveOnce(turn, task.optString("state"));
            chatChanged();
        }, e -> {
            turn.commandFailed(kindOf(e), e instanceof HostExchange.Failure ? e.getMessage() : "The request failed.");
            chatChanged();
            if(turn.state==ChatTurn.State.OUTCOME_UNKNOWN) reconcile(turn);
            // The dialog repeats the message's own line; closing it changes nothing.
            if(kindOf(e)!=HostExchange.Failure.AUTH) new AlertDialog.Builder(this).setTitle(turn.label()).setMessage(turn.text()).setPositiveButton("OK",null).show();
        });
    }

    private void reconcileOpen() { for(ChatTurn turn : chat.turns) reconcile(turn); }

    /** Read-only: asks the Host what became of this message's operation id. Never re-sends the message. */
    private void reconcile(ChatTurn turn) {
        final NativeSessionStore.Session asked=session;
        if(asked==null || !started || turn.checking || !turn.needsReconcile()) return;
        if(!asked.hostId.equals(turn.hostId)) { turn.recordGone(); chatChanged(); return; }
        JSONObject data;
        try { data=new JSONObject().put("operationId", turn.operationId); } catch(Exception e) { return; }
        turn.checking=true;
        chatChanged();
        // Bound to the message's own epoch: a restarted Host refuses (HOST_EPOCH_CHANGED) instead of answering from a new ledger.
        runCommand("operation.status", data, UUID.randomUUID().toString(), turn.epoch, res -> {
            turn.checking=false;
            JSONObject d=res.optJSONObject("data"), snap=res.optJSONObject("snapshot");
            JSONObject identity=snap==null ? null : snap.optJSONObject("hostIdentity");
            String opState=d==null ? "unknown" : d.optString("state","unknown");
            turn.reconciled(identity==null ? asked.hostId : str(identity,"hostId"), str(d,"epoch"), opState, str(d,"taskId"), str(d,"error"), System.currentTimeMillis());
            chatChanged();
            if(turn.needsReconcile() && "in_progress".equals(opState)) main.postDelayed(() -> reconcile(turn), 5000);
        }, e -> {
            turn.checking=false;
            String code=e instanceof HostExchange.Failure ? ((HostExchange.Failure) e).code : null;
            if("HOST_EPOCH_CHANGED".equals(code) || "HOST_IDENTITY_CHANGED".equals(code)) turn.recordGone(); else turn.checkFailed();
            chatChanged();
        });
    }

    private int labelColor(ChatTurn turn) {
        switch(turn.state) {
            case COMPLETED: return SUCCESS;
            case OUTCOME_UNKNOWN: case FAILED: case RECONCILED: return WARN;
            case REFUSED: case NOT_SENT: return DANGER;
            default: return MUTED;
        }
    }

    private LinearLayout bubble(String sender, String body, boolean user, String label, int labelColor) {
        LinearLayout bubble=new LinearLayout(this);
        bubble.setOrientation(LinearLayout.VERTICAL);
        bubble.setBackground(surface(user ? ELEVATED : PANEL, 8));
        bubble.setPadding(dp(12), dp(8), dp(12), dp(8));
        TextView from=text(sender, 11, user ? ACCENT : SUCCESS);
        from.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        bubble.addView(from);
        if(label!=null) bubble.addView(text(label, 12, labelColor));
        TextView content=text(body, 14, FG);
        content.setTextIsSelectable(true);
        bubble.addView(content);
        bubble.setContentDescription(sender + ": " + (label==null ? "" : label + ". ") + body);
        return bubble;
    }

    /** What the user can do about a message whose outcome is open: look, never re-send it. */
    private View recoveryActions(ChatTurn turn) {
        LinearLayout row=new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        if(turn.needsReconcile()) {
            Button check=button(turn.checking ? "Checking the workstation…" : "Check workstation", false, v -> reconcile(turn));
            check.setEnabled(!turn.checking);
            add(row, check, 8);
        }
        add(row, button("View workstation tasks", false, v -> { activeTab=0; renderCurrentTab(true); schedulePoll(0); }), 8);
        if(turn.state==ChatTurn.State.OUTCOME_UNKNOWN && !turn.released)
            add(row, button("Send a new message anyway…", false, v -> new AlertDialog.Builder(this)
                    .setTitle("Send a new message?")
                    .setMessage("The earlier message may already have run on the workstation. Bunny A could not confirm it and did not send it again. A new message is a separate request: if the earlier one ran, both will have run.")
                    .setNegativeButton("Keep waiting", null)
                    .setPositiveButton("I understand", (d, w) -> { turn.release(); chatChanged(); }).show()), 8);
        return row;
    }

    private ChatTurn followed() { for(ChatTurn t : chat.turns) if(t.following()) return t; return null; }

    private void showChatTab() {
        LinearLayout body=page("Companion Chat");
        statusView=text(statusLine(), 12, lastFailure==null ? MUTED : WARN);
        add(body, statusView, 6);
        banner(body, "🛡️ Workstation authority", "The phone can ask for local, tool-free answers and stop them. Files, shell and approvals stay on Windows.", ACCENT, washAccent);

        LinearLayout chatBox=new LinearLayout(this);
        chatBox.setOrientation(LinearLayout.VERTICAL);
        chatBox.setBackground(surface(PANEL, 10));
        chatBox.setPadding(dp(12), dp(12), dp(12), dp(12));
        if(chat.turns.isEmpty()) chatBox.addView(text("No messages yet.", 13, MUTED));
        for(ChatTurn turn : chat.turns) {
            String said=turn.prompt!=null ? turn.prompt : "Message sent at " + DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(turn.sentAt)) + ". Its text is not kept on this phone after Bunny A restarts.";
            add(chatBox, bubble("You", said, true, null, MUTED), 6);
            LinearLayout reply=bubble(turn.sender, turn.text(), false, turn.label() + (turn.checking ? " · checking the workstation…" : ""), labelColor(turn));
            if(turn.state==ChatTurn.State.OUTCOME_UNKNOWN || turn.state==ChatTurn.State.RECONCILED) reply.addView(recoveryActions(turn));
            add(chatBox, reply, 6);
        }
        add(body, chatBox, 14);

        EditText input=new EditText(this);
        input.setHint("Ask the workstation…");
        input.setContentDescription("Message");
        input.setTextColor(FG);
        input.setHintTextColor(MUTED);
        input.setBackground(surface(ELEVATED, 8));
        input.setPadding(dp(14), dp(12), dp(14), dp(12));
        input.setMinHeight(dp(48));
        input.setText(chatDraft);
        input.setSelection(chatDraft.length());
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) { chatDraft=s.toString(); }
        });
        add(body, input, 12);

        LinearLayout actions=new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        ChatTurn open=chat.blocking(), followed=followed();
        Button sendBtn=button(open==null ? "Send" : open.state==ChatTurn.State.OUTCOME_UNKNOWN ? "Resolve above first" : "Waiting…", true, v -> sendChat(chatDraft.trim()));
        sendBtn.setEnabled(open==null && lastFailure==null);
        Button stopBtn=button("Stop", false, v -> {
            ChatTurn t=followed();
            if(t==null) return;
            try { runCommand("stop", new JSONObject().put("id", t.taskId), null); } catch(Exception ignored) {}
        });
        stopBtn.setEnabled(followed!=null);
        actions.addView(sendBtn, new LinearLayout.LayoutParams(0, -2, 2f));
        LinearLayout.LayoutParams stopParams=new LinearLayout.LayoutParams(0, -2, 1f);
        stopParams.leftMargin=dp(8);
        actions.addView(stopBtn, stopParams);
        add(body, actions, 10);
        // Newest message and the input stay in view after each update.
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
    }

    // ==========================================
    // BUNNY SKYDRIVE (LOCAL-FIRST PRIVATE CLOUD)
    // ==========================================

    private void loadSkyDrive(String path) {
        skyDrivePath = path == null ? "" : path;
        try {
            runCommand("skydrive.list", new JSONObject().put("path", skyDrivePath), res -> {
                JSONObject d = res.optJSONObject("data");
                if (d == null) d = res;
                skyDriveEntries = d.optJSONArray("entries");
                if (skyDriveEntries == null) skyDriveEntries = new JSONArray();
                runCommand("skydrive.trash.list", new JSONObject(), tRes -> {
                    JSONObject td = tRes.optJSONObject("data");
                    if (td == null) td = tRes;
                    skyDriveTrash = td.optJSONArray("items");
                    if (skyDriveTrash == null) skyDriveTrash = new JSONArray();
                    renderCurrentTab(true);
                });
            });
        } catch (Exception ignored) {}
    }

    private void showSkyDriveTab() {
        LinearLayout body = page("Bunny SkyDrive");
        JSONObject sd = snapshot == null ? null : snapshot.optJSONObject("skydrive");
        String stats = sd == null
                ? "Private cloud vault hosted on your workstation"
                : sd.optInt("fileCount", 0) + " files · " + sd.optInt("folderCount", 0) + " folders · "
                  + sd.optInt("trashCount", 0) + " trash · sync " + sd.optString("syncCursor", "");
        add(body, text(stats, 12, MUTED), 6);

        LinearLayout topActions = new LinearLayout(this);
        topActions.setOrientation(LinearLayout.HORIZONTAL);
        topActions.addView(smallButton("Refresh", ACCENT, v -> loadSkyDrive(skyDrivePath)));
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-2, -2);
        tp.leftMargin = dp(8);
        topActions.addView(smallButton(skyDriveShowTrash ? "Browse" : "Trash (" + skyDriveTrash.length() + ")", MUTED, v -> {
            skyDriveShowTrash = !skyDriveShowTrash;
            loadSkyDrive(skyDrivePath);
        }), tp);
        if (!skyDriveShowTrash && !skyDrivePath.isEmpty()) {
            topActions.addView(smallButton("↑ Up", MUTED, v -> {
                int idx = skyDrivePath.lastIndexOf('/');
                loadSkyDrive(idx > 0 ? skyDrivePath.substring(0, idx) : "");
            }), tp);
        }
        add(body, topActions, 10);

        EditText nameInput = new EditText(this);
        nameInput.setSingleLine(true);
        nameInput.setTextColor(FG);
        nameInput.setHintTextColor(MUTED);
        nameInput.setHint("New folder or note.md…");
        nameInput.setBackground(surface(PANEL));
        nameInput.setPadding(dp(12), dp(10), dp(12), dp(10));
        add(body, nameInput, 10);

        LinearLayout createRow = new LinearLayout(this);
        createRow.setOrientation(LinearLayout.HORIZONTAL);
        createRow.addView(smallButton("+ Folder", ACCENT, v -> {
            String n = nameInput.getText().toString().trim();
            if (n.isEmpty()) return;
            String target = skyDrivePath.isEmpty() ? n : skyDrivePath + "/" + n;
            try { runCommand("skydrive.mkdir", new JSONObject().put("path", target), r -> loadSkyDrive(skyDrivePath)); } catch (Exception ignored) {}
        }));
        createRow.addView(smallButton("+ Note", SUCCESS, v -> {
            String n = nameInput.getText().toString().trim();
            if (n.isEmpty()) return;
            if (!n.contains(".")) n += ".md";
            String target = skyDrivePath.isEmpty() ? n : skyDrivePath + "/" + n;
            try {
                runCommand("skydrive.write", new JSONObject().put("path", target).put("content", "# " + n + "\n\n").put("encoding", "utf8"), r -> loadSkyDrive(skyDrivePath));
            } catch (Exception ignored) {}
        }), tp);
        add(body, createRow, 8);

        add(body, text(skyDriveShowTrash ? "Trash" : "/" + skyDrivePath, 13, ACCENT), 12);

        if (skyDriveShowTrash) {
            if (skyDriveTrash.length() == 0) add(body, text("Trash is empty.", 13, MUTED), 8);
            for (int i = 0; i < skyDriveTrash.length(); i++) {
                JSONObject item = skyDriveTrash.optJSONObject(i);
                if (item == null) continue;
                String tid = item.optString("id", "");
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.VERTICAL);
                row.setBackground(surface(PANEL, 8));
                row.setPadding(dp(12), dp(10), dp(12), dp(10));
                row.addView(text("[Trash] " + item.optString("originalPath", tid), 13, FG));
                row.addView(smallButton("Restore", SUCCESS, v -> {
                    try { runCommand("skydrive.trash.restore", new JSONObject().put("trashId", tid), r -> loadSkyDrive(skyDrivePath)); } catch (Exception ignored) {}
                }));
                add(body, row, 8);
            }
        } else {
            if (skyDriveEntries.length() == 0) add(body, text("Tap Refresh to load SkyDrive files or create a note above.", 13, MUTED), 8);
            for (int i = 0; i < skyDriveEntries.length(); i++) {
                JSONObject e = skyDriveEntries.optJSONObject(i);
                if (e == null) continue;
                String ep = e.optString("path", "");
                boolean isDir = "folder".equals(e.optString("kind"));
                Button itemBtn = button((isDir ? "[Folder] " : "[File] ") + e.optString("name", ep) + (isDir ? "" : " (" + e.optLong("size", 0) + " B)"), false, v -> {
                    if (isDir) {
                        loadSkyDrive(ep);
                    } else {
                        try {
                            runCommand("skydrive.read", new JSONObject().put("path", ep), res -> {
                                JSONObject d = res.optJSONObject("data");
                                if (d == null) d = res;
                                skyDriveSelectedFile = ep;
                                skyDriveSelectedSha = d.optString("sha256", "");
                                skyDriveFileContent = "utf8".equals(d.optString("encoding", "utf8")) ? d.optString("content", "") : "[Binary file]";
                                renderCurrentTab(true);
                            });
                        } catch (Exception ignored) {}
                    }
                });
                add(body, itemBtn, 6);
            }
        }

        if (!skyDriveSelectedFile.isEmpty()) {
            add(body, text("Editing /" + skyDriveSelectedFile, 13, ACCENT), 14);
            EditText editor = new EditText(this);
            editor.setTextColor(FG);
            editor.setBackground(surface(PANEL));
            editor.setPadding(dp(12), dp(10), dp(12), dp(10));
            editor.setMinLines(4);
            editor.setText(skyDriveFileContent);
            add(body, editor, 6);

            LinearLayout fileActs = new LinearLayout(this);
            fileActs.setOrientation(LinearLayout.HORIZONTAL);
            fileActs.addView(smallButton("Save Version", SUCCESS, v -> {
                try {
                    JSONObject payload = new JSONObject()
                            .put("path", skyDriveSelectedFile)
                            .put("content", editor.getText().toString())
                            .put("encoding", "utf8");
                    if (!skyDriveSelectedSha.isEmpty()) payload.put("expectedSha256", skyDriveSelectedSha);
                    runCommand("skydrive.write", payload, r -> loadSkyDrive(skyDrivePath));
                } catch (Exception ignored) {}
            }));
            fileActs.addView(smallButton("Trash", DANGER, v -> {
                String del = skyDriveSelectedFile;
                try {
                    runCommand("skydrive.delete", new JSONObject().put("path", del), r -> {
                        skyDriveSelectedFile = "";
                        skyDriveFileContent = "";
                        loadSkyDrive(skyDrivePath);
                    });
                } catch (Exception ignored) {}
            }), tp);
            add(body, fileActs, 8);
        }
    }

    // ==========================================
    // SYSTEM & SESSION
    // ==========================================

    private void row(LinearLayout card, String label, String value, int color) {
        TextView l=text(label, 12, MUTED);
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin=dp(10);
        card.addView(l, lp);
        card.addView(text(value, 13, color));
    }

    private void showSystemTab() {
        LinearLayout body=page("Workstation Connection");
        appearanceSection(body);
        LinearLayout card=new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(surface(PANEL, 12));
        card.setPadding(dp(14), dp(4), dp(14), dp(14));
        row(card, "Status", statusLine(), lastFailure==null ? SUCCESS : WARN);
        row(card, "Transport", transportLabel() + (lastLatencyMs>=0 ? " (" + lastLatencyMs + " ms round-trip)" : ""), streamLive ? SUCCESS : MUTED);
        row(card, "HTTPS origin", session.origin, FG);
        row(card, "Pinned workstation identity", session.hostId, ACCENT);
        JSONObject identity=snapshot.optJSONObject("hostIdentity");
        row(card, "Host epoch (changes when the Host restarts)", identity==null ? "unknown" : identity.optString("epoch","unknown"), FG);
        row(card, "Sync strategy", streamLive
                ? "Real-time HTTPS SSE push invalidation active with a 25 s canonical safety poll."
                : "Automatic HTTPS polling fallback active while attempting to restore Live SSE.", MUTED);
        row(card, "Permissions", "INTERNET only. Zero background telemetry, zero extra permissions.", MUTED);
        add(body, card, 14);

        add(body, button("Test & Sync Now", true, v -> {
            schedulePoll(0);
            if(!streamLive) { stopEventStream(); streamFailures=0; startEventStream(); }
        }), 20);
        add(body, button("Unpair & Revoke This Phone", false, v -> new AlertDialog.Builder(this)
                .setTitle("Revoke this phone?")
                .setMessage("The workstation invalidates this phone's credential now, and the phone erases its Android Keystore key.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Revoke", (dialog, which) -> revoke())
                .show()), 12);
    }

    private void forgetLocally() {
        stopEventStream();
        boolean cleared=store.clear();
        session=null; snapshot=null; lastFailure=null; chat.turns.clear(); saveChat();
        pairing(cleared ? null : "This phone could not confirm erasing its local key. Clear Bunny A's app data in Android Settings to finish.");
    }

    private void offline() {
        main.removeCallbacks(poll);
        stopEventStream();
        secure(false);
        int kind=lastFailure==null ? HostExchange.Failure.NETWORK : lastFailure.kind;
        boolean terminal=kind==HostExchange.Failure.AUTH || kind==HostExchange.Failure.IDENTITY;
        LinearLayout body=page(kind==HostExchange.Failure.AUTH ? "Pair Again" : kind==HostExchange.Failure.IDENTITY ? "Workstation Changed" : "Connection Unavailable");
        add(body, text(lastFailure==null ? "The workstation could not be reached." : lastFailure.getMessage(), 15, terminal ? WARN : MUTED), 16);
        if(!terminal) add(body, text("Retrying automatically in " + Math.max(0,(nextRetryAt-System.currentTimeMillis())/1000) + " s.", 13, MUTED), 8);
        add(body, button("Try Again Now", !terminal, v -> { lastFailure=null; streamFailures=0; loading("Connecting securely to workstation…"); schedulePoll(0); startEventStream(); }), 24);
        add(body, button("Forget Locally & Re-Pair", terminal, v -> new AlertDialog.Builder(this)
                .setTitle("Forget this pairing?")
                .setMessage("Removes this phone's credential and its Android Keystore key. Revoke the device on Windows too if it is still listed.")
                .setNegativeButton("Keep", null).setPositiveButton("Forget", (dialog, which) -> forgetLocally()).show()), 12);
    }

    private void revoke() {
        if(session==null){pairing(null);return;}
        final NativeSessionStore.Session current=session;
        main.removeCallbacks(poll);
        stopEventStream();
        loading("Revoking this phone on the workstation…");
        commands.execute(() -> {
            try {
                client.revoke(current);
                post(() -> {
                    boolean cleared=store.clear();
                    session=null; snapshot=null; lastFailure=null; chat.turns.clear(); saveChat();
                    pairing(cleared ? "This phone was revoked and its local key erased." : "Revoked on the workstation, but this phone could not confirm erasing its local key. Clear Bunny A's app data in Android Settings.");
                });
            } catch(Exception ex){
                post(() -> {
                    LinearLayout body=page("Revocation Not Confirmed");
                    add(body,text("The workstation did not confirm revocation: " + (ex instanceof HostExchange.Failure ? ex.getMessage() : "the request failed.") + " This phone kept its credential.",14,MUTED),16);
                    add(body,button("Try Again",true,v -> revoke()),20);
                    add(body,button("Back",false,v -> { renderCurrentTab(true); schedulePoll(0); }),10);
                });
            }
        });
    }

    @Override public void onBackPressed() { handleBack(); }

    /** Back from another tab returns to the first one; from the first tab it leaves the app as the system would. */
    private void handleBack() {
        if(session!=null && snapshot!=null && activeTab!=0) {
            activeTab=0;
            renderCurrentTab(true);
        } else if(Build.VERSION.SDK_INT>=33) {
            // The registered callback replaces the system's default, so do what it does: a task root goes to the background.
            if(isTaskRoot()) moveTaskToBack(false); else finish();
        } else {
            super.onBackPressed();
        }
    }
}
