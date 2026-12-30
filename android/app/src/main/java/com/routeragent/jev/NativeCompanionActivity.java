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
import android.view.Gravity;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.Toast;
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
    private long lastSyncAt;
    private JSONObject snapshot;
    private String renderedSignature="";
    private TextView statusView;

    private int activeTab=0; // 0 = Tasks, 1 = Chat, 2 = SkyDrive, 3 = System
    // Process-wide so a rotated or recreated screen keeps every message's state; open messages are also stored (ChatTurn.encode).
    private static ChatTurn.Book chat;
    private SharedPreferences chatStore;
    private String chatDraft="";
    private String pairingAddress="";
    private String skyDrivePath="";
    private String skyDriveSelectedFile="";
    private String skyDriveSelectedSha="";
    private String skyDriveFileContent="";
    private boolean skyDriveShowTrash=false;
    private JSONArray skyDriveEntries=new JSONArray();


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
        Object retained=getLastNonConfigurationInstance();
        loading("Connecting securely to workstation…");
        reads.execute(() -> {
            try {
                NativeSessionStore.Session saved=store.load();
                post(() -> { session=saved; if(saved==null) pairing(null); else {
                    restoreFile(retained);
                    schedulePoll(0);
                    startEventStream();
                    reconcileOpen();
                } });
            } catch(Exception e) {
                post(() -> pairing("This phone could not unlock its protected session (Android Keystore). Revoke the old device on your workstation, then pair again."));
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
        boolean systemDark=(getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)==Configuration.UI_MODE_NIGHT_YES;
        return appearance.isDark(systemDark);
    }

    private AlertDialog.Builder dialogBuilder() {
        return new AlertDialog.Builder(this,darkNow() ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert);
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
        TextView heading=text("Appearance", 15, FG);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        if(Build.VERSION.SDK_INT>=28) heading.setAccessibilityHeading(true);
        looks.addView(heading);
        looks.addView(text("Only changes how Bunny looks on this phone.", 12, MUTED));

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
            choice.setPadding(dp(4),dp(8),dp(4),dp(8));
            choice.setStateListAnimator(null);
            choice.setTextSize(13);
            choice.setTextColor(chosen?palette.onAccent:FG);
            choice.setBackground(interactiveSurface(chosen?ACCENT:Color.TRANSPARENT, 12));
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

        TextView label=text("Glass intensity", 12, FG);

        final TextView live=text(appearance.glassIntensity() + "%", 13, ACCENT);
        LinearLayout intensity=horizontal();
        intensity.addView(label,flex());
        intensity.addView(live);
        add(looks,intensity,16);
        SeekBar seek=new SeekBar(this);
        seek.setThumbTintList(ColorStateList.valueOf(ACCENT));
        seek.setProgressTintList(ColorStateList.valueOf(ACCENT));
        seek.setMinimumHeight(dp(48));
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
        updateConnection();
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
        if(snapshot==null) offline(); else renderCurrentTab(false);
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
                post(() -> { if(asked!=session) return; if(done!=null) done.ok(result); schedulePoll(0); });
            } catch(Exception e) {
                post(() -> {
                    if(asked!=session) return;
                    if(failed!=null) failed.failed(e);
                    if(e instanceof HostExchange.Failure && ((HostExchange.Failure) e).kind==HostExchange.Failure.AUTH) { lastFailure=(HostExchange.Failure) e; offline(); return; }
                    if(failed==null) {
                        int kind=e instanceof HostExchange.Failure ? ((HostExchange.Failure) e).kind : 0;
                        // Only a Host refusal or a send that never left the phone is "not done"; the rest stay open.
                        String title=kind==HostExchange.Failure.OUTCOME_UNKNOWN ? "Outcome unknown" : kind==HostExchange.Failure.FAILED ? "Failed, may have partly applied" : "Not done";
                        dialogBuilder().setTitle(title).setMessage(e instanceof HostExchange.Failure ? e.getMessage() : "The request failed.").setPositiveButton("OK",null).show();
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
        int topTint = darkNow() ? Color.rgb(16,23,43) : Color.rgb(234,239,248);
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
        if(color==PANEL || color==ELEVATED) {
            int opacity=Color.alpha(rimStroke);
            base.setStroke(Math.max(1,dp(1)/2),darkNow()?Color.argb(opacity/5,205,220,255):Color.argb(opacity/6,70,94,145));
        }

        if (color != PANEL) return base;

        // Top specular sheen layer for smoked liquid glass depth
        int sheenAlpha = darkNow() ? 9 : 55;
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
        b.setMinimumHeight(dp(48));
        b.setPadding(dp(12),dp(9),dp(12),dp(9));
        b.setStateListAnimator(null);
        b.setTextSize(15);
        b.setTypeface(Typeface.DEFAULT, primary ? Typeface.BOLD : Typeface.NORMAL);
        b.setTextColor(primary?palette.onAccent:FG);
        b.setBackground(interactiveSurface(primary?ACCENT:PANEL, 12));

        b.setOnClickListener(action);
        return b;
    }

    private void post(Runnable action) {
        main.post(() -> {if(!destroyed && !isFinishing()) action.run();});
    }

    private ScrollView scroll;

    private Drawable icon(int resource,int color,int size) {
        Drawable image=getDrawable(resource).mutate();
        image.setTint(color);
        image.setBounds(0,0,dp(size),dp(size));
        return image;
    }

    private ImageButton iconButton(int resource,String label,View.OnClickListener action) {
        ImageButton b=new ImageButton(this);
        b.setImageDrawable(icon(resource,ACCENT,22));
        b.setBackground(interactiveSurface(Color.TRANSPARENT,24));
        b.setContentDescription(label);
        b.setOnClickListener(action);
        b.setMinimumHeight(dp(48));
        b.setMinimumWidth(dp(48));
        return b;
    }

    private LinearLayout horizontal() {
        LinearLayout line=new LinearLayout(this);
        line.setGravity(Gravity.CENTER_VERTICAL);
        return line;
    }

    private LinearLayout.LayoutParams flex() {
        return new LinearLayout.LayoutParams(0,-2,1);
    }

    private TextView heading(String value,int size) {
        TextView title=text(value,size,FG);
        title.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        if(Build.VERSION.SDK_INT>=28) title.setAccessibilityHeading(true);
        return title;
    }

    private LinearLayout panel() {
        LinearLayout card=new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16),dp(16),dp(16),dp(16));
        card.setBackground(surface(PANEL,18));
        return card;
    }

    private void centered(LinearLayout parent,TextView child,int margin) {
        child.setGravity(Gravity.CENTER);
        add(parent,child,margin);
    }

    private void changeTab(int next) {
        if(next==activeTab) { scroll.smoothScrollTo(0,0); return; }
        if(next==2 && skyDriveSelectedFile.isEmpty() && !filesLoading) filesLoaded=false;
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(root.getWindowToken(),0);
        activeTab=next;
        renderCurrentTab(true);
        schedulePoll(0);
    }

    private TextView connection;
    private boolean onTab;
    private final int[] offsets=new int[4];
    private int lastTab=-1;

    private void updateConnection() {
        if(connection==null) return;
        connection.setText(lastFailure==null ? "Connected" : "Offline");
        int tint=lastFailure==null ? SUCCESS : WARN;
        connection.setTextColor(tint);
        GradientDrawable dot=new GradientDrawable();
        dot.setShape(GradientDrawable.OVAL);
        dot.setColor(tint);
        dot.setBounds(0,0,dp(7),dp(7));
        connection.setCompoundDrawablesRelative(dot,null,null,null);
        connection.setCompoundDrawablePadding(dp(6));
    }

    private LinearLayout page(String name) { return page(name,false); }

    private LinearLayout page(String name, boolean tab) {
        if(lastTab>=0 && scroll!=null) offsets[lastTab]=scroll.getScrollY();
        lastTab=tab ? activeTab : -1;
        onTab=tab;
        if(!tab || activeTab!=1) chatInput=null;
        root.removeAllViews();
        root.setBackground(backdropDrawable());
        getWindow().getDecorView().setSystemUiVisibility(darkNow() ? 0 :
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(navBg);
        statusView=null;
        connection=null;
        scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout body=new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        int margin=dp(Math.max(18,(getResources().getConfiguration().screenWidthDp-560)/2));
        body.setPadding(margin,dp(12),margin,dp(24));
        LinearLayout brand=horizontal();
        ImageView mark=new ImageView(this);
        mark.setImageResource(R.drawable.jev_icon);
        brand.addView(mark,dp(32),dp(32));
        TextView word=text("Bunny",19,FG);
        word.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        word.setPadding(dp(9),0,0,0);
        brand.addView(word,flex());
        if(tab) {
            connection=text("",13,MUTED);
            connection.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            brand.addView(connection);
            updateConnection();
            brand.addView(iconButton(R.drawable.ic_refresh,"Refresh "+name,v -> {
                if(activeTab==2 && skyDriveSelectedFile.isEmpty()) reloadFiles();
                else {
                    schedulePoll(0);
                    Toast.makeText(this,"Checking workstation…",Toast.LENGTH_SHORT).show();
                }
            }),dp(48),dp(48));
        }
        add(body,brand,0);
        if(!name.isEmpty()) add(body,heading(name,30),tab ? 12 : 24);
        if(tab && lastFailure!=null) banner(body,"Showing saved data",statusLine(),WARN,washWarn);
        scroll.addView(body);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1f));
        if(tab) {
            root.addView(createBottomNavigation(),new LinearLayout.LayoutParams(-1,-2));
            ScrollView target=scroll;
            int y=offsets[activeTab];
            if(y>0) target.post(() -> target.scrollTo(0,y));
        }
        return body;
    }

    private View createBottomNavigation() {
        LinearLayout nav=horizontal();
        nav.setBackgroundColor(navBg);
        nav.setPadding(dp(6),dp(6),dp(6),dp(6));
        nav.setElevation(dp(5));
        String[] names={"Work","Chat","Files","Settings"};
        int[] icons={R.drawable.ic_work,R.drawable.ic_chat,R.drawable.ic_folder,R.drawable.ic_settings};
        for(int i=0;i<names.length;i++) {
            final int index=i;
            boolean selected=activeTab==i;
            Button item=button(names[i],false,v -> changeTab(index));
            int color=selected ? ACCENT : MUTED;
            item.setTextColor(color);
            item.setTypeface(Typeface.DEFAULT,selected ? Typeface.BOLD : Typeface.NORMAL);
            item.setTextSize(12);
            item.setPadding(dp(1),dp(7),dp(1),dp(6));
            item.setCompoundDrawables(null,icon(icons[i],color,22),null,null);
            item.setCompoundDrawablePadding(dp(4));
            item.setBackground(interactiveSurface(selected ? washAccent : Color.TRANSPARENT,16));
            item.setSelected(selected);
            item.setContentDescription(names[i]+" tab");
            nav.addView(item,flex());
        }
        return nav;
    }

    private void loading(String message) {
        LinearLayout body=page("");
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
        fileGeneration++;
        filesLoaded=filesLoading=saving=skyDriveShowTrash=false;
        skyDriveEntries=new JSONArray();
        skyDrivePath=skyDriveSelectedFile=skyDriveFileContent=skyDriveSelectedSha=fileDraft="";
        java.util.Arrays.fill(offsets,0);
        secure(true);
        LinearLayout body=page("Pair your phone");
        add(body,text("Open Bunny on your computer. Paste its invite or enter the address and code below.",15,MUTED),8);
        if(error!=null) banner(body,"Pairing notice",error,WARN,washWarn);

        final TextView inviteBanner=text("",12,SUCCESS);
        inviteBanner.setVisibility(View.GONE);
        inviteBanner.setBackground(surface(washAccent,8));
        inviteBanner.setPadding(dp(12),dp(8),dp(12),dp(8));

        LinearLayout formCard=new LinearLayout(this);
        formCard.setOrientation(LinearLayout.VERTICAL);
        formCard.setBackground(surface(PANEL,14));
        formCard.setPadding(dp(14),dp(14),dp(14),dp(14));

        formCard.addView(heading("Workstation address",14));
        EditText address=new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        address.setTextColor(FG);
        address.setHintTextColor(MUTED);
        address.setHint("https://your-computer");
        address.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        address.setPadding(dp(14),dp(12),dp(14),dp(12));
        address.setMinHeight(dp(48));
        address.setBackground(surface(ELEVATED,10));
        address.setContentDescription("Workstation HTTPS address");
        // The WebView build saved this address; reuse it once so an upgraded phone does not retype it.
        address.setText(!pairingAddress.isEmpty() ? pairingAddress : getSharedPreferences("MainActivity",MODE_PRIVATE).getString("server_url",""));
        add(formCard,address,6);

        add(formCard,heading("Pairing code",14),16);
        EditText code=new EditText(this);
        code.setSingleLine(true);
        code.setSaveEnabled(false);
        code.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS|InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        code.setTextColor(FG);
        code.setHintTextColor(MUTED);
        code.setHint("Valid for 10 minutes");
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
                        inviteBanner.setTextColor(SUCCESS);
                        inviteBanner.setText("Invite loaded. Check the address before pairing.");
                        inviteBanner.setVisibility(View.VISIBLE);
                        applyingInvite[0]=false;
                    }
                }
            }
        });

        Button paste=button("Paste invite",false,v -> {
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
            inviteBanner.setText("Invite loaded. Check the address before pairing.");
            inviteBanner.setVisibility(View.VISIBLE);
        });
        paste.setCompoundDrawablesRelative(icon(R.drawable.ic_clipboard,ACCENT,20),null,null,null);
        paste.setTextColor(ACCENT);
        paste.setBackground(interactiveSurface(washAccent,14));
        add(body,paste,20);
        add(body,inviteBanner,10);
        add(body,formCard,14);

        Button pair=button("Pair securely",true,v -> {
            final String origin=address.getText().toString(), pairingCode=code.getText().toString().trim();
            if(pairingCode.isEmpty()){code.setError("Enter the one-time pairing code.");return;}
            try {ServerAddress.normalize(origin);} catch(IllegalArgumentException ex){address.setError(ex.getMessage());return;}
            pairingAddress=ServerAddress.normalize(origin);
            loading("Pairing with your workstation…");
            reads.execute(() -> {
                try {
                    NativeSessionStore.Session paired=client.pair(origin,pairingCode,"Bunny Android Native Companion");
                    store.save(paired);
                    post(() -> { secure(false); pairingAddress=""; session=paired; activeTab=0; schedulePoll(0); startEventStream(); loading("Paired. Loading workstation state…"); });
                } catch(HostExchange.Failure f) {
                    post(() -> pairing(f.kind==HostExchange.Failure.NETWORK ? "The workstation could not be reached. Check the address and that it is running." : f.getMessage()));
                } catch(Exception ex){
                    post(() -> pairing("Pairing failed. Check the address, that the workstation is running, and that the code is fresh."));
                }
            });
        });
        add(body,pair,18);
        code.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        code.setOnEditorActionListener((view,action,event) -> action==EditorInfo.IME_ACTION_DONE && pair.performClick());
        centered(body,text("Android Keystore protects your sign-in. Scanning the QR code opens your browser and pairs the browser, not this app.",13,MUTED),18);
    }

    // ==========================================
    // RENDERING
    // ==========================================

    private String transportLabel() {
        if(lastFailure!=null) return "Reconnecting";
        return streamLive ? "Live" : "HTTPS";
    }

    private String statusLine() {
        if(lastFailure!=null) {
            return lastFailure.getMessage()+" Last updated "+DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(lastSyncAt))+". Retrying automatically.";
        }
        String lat=lastLatencyMs>=0 ? " · " + lastLatencyMs + " ms" : "";
        return transportLabel() + lat + " · Updated " + DateFormat.getTimeInstance(DateFormat.MEDIUM).format(new Date(lastSyncAt));
    }

    /** Rebuilds the tab only when what it shows changed, so polling does not reset scrolling or typing. */
    private void renderCurrentTab(boolean force) {
        if(snapshot==null) { if(session!=null) loading("Connecting securely to workstation…"); return; }
        String signature=activeTab+"|"+(lastFailure==null ? "" : lastFailure.getMessage())+"|";
        switch(activeTab) {
            case 0: signature+=String.valueOf(snapshot.optJSONObject("persistentTasks"))+snapshot.optJSONObject("missions")
                    +snapshot.optJSONArray("tasks")+snapshot.optJSONObject("skydive"); break;
            case 1: signature+=chat.signature(); break;
            case 2: break; // File operations own this view. Polling must never reset the editor.
            default: signature+=String.valueOf(snapshot.optJSONObject("hostIdentity"))+snapshot.optJSONObject("freeMesh")+streamLive;
        }
        if(!force && onTab && signature.equals(renderedSignature)) return;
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
        b.setMinimumHeight(dp(48));
        b.setPadding(dp(12),dp(9),dp(12),dp(9));
        b.setStateListAnimator(null);
        b.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        b.setTextColor(color);
        int bg = (color == DANGER) ? washDanger : (color == WARN ? washWarn : washAccent);
        b.setBackground(interactiveSurface(bg, 10));
        b.setOnClickListener(action);
        return b;
    }

    private void confirmStop(String title, String action, JSONObject data) {
        dialogBuilder().setTitle("Stop “" + title + "”?").setMessage("The workstation stops this work. It cannot be resumed from the phone.")
                .setNegativeButton("Keep running", null).setPositiveButton("Stop", (d, w) -> runCommand(action, data, null)).show();
    }

    private void briefingDialog() {
        EditText input=new EditText(this);
        input.setTextColor(FG);
        input.setHintTextColor(MUTED);
        input.setHint("Briefing topic");
        input.setPadding(dp(20),dp(10),dp(20),dp(10));
        input.setSingleLine();
        input.setMinHeight(dp(52));
        AlertDialog dialog=dialogBuilder().setTitle("Model briefing")
                .setMessage("Bunny uses a local model without web sources and saves the result in Files.")
                .setView(input).setNegativeButton("Cancel",null).setPositiveButton("Start",null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String topic=input.getText().toString().trim();
            if(topic.isEmpty()) { input.setError("Enter a topic"); return; }
            try {
                runCommand("skydive.start",new JSONObject().put("topic",topic).put("preset","research")
                        .put("localOnly",true).put("saveToSkyDrive",true),r -> schedulePoll(0));
                dialog.dismiss();
            } catch(org.json.JSONException e) { input.setError("Check the topic"); }
        });
    }

    private void showTasksTab() {
        LinearLayout body=page("Work",true);
        LinearLayout list=new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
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
            String detail="Mission · " + CompanionUi.state(state) + (progress!=null ? " · " + progress.optInt("completed") + "/" + progress.optInt("total") + " steps done" : "");
            boolean stoppable="planning".equals(state) || "running".equals(state) || "ready".equals(state) || "waiting_for_user".equals(state) || "verifying".equals(state) || "waiting_for_approval".equals(state);
            addCard(body, m.optString("title","Mission"), detail, stoppable ? "mission.stop" : null, m.optString("id"));
            shown++;
        }
        for(int i=0; tasks!=null && i<Math.min(tasks.length(),30); i++) {
            JSONObject t=tasks.optJSONObject(i);
            if(t==null) continue;
            if(t.optBoolean("corrupt")) { addCard(body, "Unreadable task record", "Needs attention on your workstation", null, null); shown++; continue; }
            String state=t.optString("state","UNKNOWN");
            if(t.optJSONObject("pendingAction")!=null || "AWAITING_APPROVAL".equals(state)) approvals++;
            JSONObject progress=t.optJSONObject("progress");
            String detail="Task · " + CompanionUi.state(t.optString("truthState", state)) + (progress!=null ? " · " + progress.optInt("done") + "/" + progress.optInt("total") + " steps" : "");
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
            String detail="Chat · " + CompanionUi.state(state) + " · " + t.optString("provider","?") + " · " + t.optString("model","?") + " · " + DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(t.optLong("createdAt")));
            boolean stoppable=!"completed".equals(state) && !"failed".equals(state) && !"stopped".equals(state);
            addCard(body, prompt.length()>80 ? prompt.substring(0,80) + "…" : prompt, detail, stoppable ? "stop" : null, t.optString("id"));
            shown++;
        }
        // Bunny SkyDive quick launcher + active dives
        JSONObject sdObj = snapshot == null ? null : snapshot.optJSONObject("skydive");
        JSONArray dives = sdObj == null ? null : sdObj.optJSONArray("dives");
        for (int i = 0; dives != null && i < Math.min(dives.length(), 4); i++) {
            JSONObject d = dives.optJSONObject(i);
            if (d == null) continue;
            String st = d.optString("status", "unknown");
            String det="Model briefing · "+CompanionUi.state(st)+" · "+d.optInt("completedTracks",0)+"/"+d.optInt("trackCount",0)+" tracks";
            addCard(list,d.optString("topic","Model briefing"),det,"running".equals(st) ? "skydive.cancel" : null,d.optString("id"));
            shown++;
        }

        if(approvals>0) banner(body,approvals+" waiting for approval","Review these requests on your workstation.",WARN,washWarn);
        if(shown==0 && lastFailure!=null) {
            add(body,text("Waiting for updated work from your computer.",15,MUTED),20);
        } else if(shown==0) {
            LinearLayout empty=panel();
            empty.addView(new BunnyScene(this,darkNow(),false),-1,dp(156));
            centered(empty,heading("All caught up",22),8);
            centered(empty,text("Tasks and conversations from your workstation will appear here.",14,MUTED),6);
            add(empty,button("Start a chat",true,v -> changeTab(1)),20);
            add(body,empty,18);
        } else {
            add(body,text("Track work and stop running tasks here. Review approvals on your workstation.",14,MUTED),5);
        }
        Button brief=button("Model briefing",false,v -> briefingDialog());
        brief.setCompoundDrawablesRelative(icon(R.drawable.ic_spark,ACCENT,22),null,icon(R.drawable.ic_plus,ACCENT,20),null);
        brief.setTextColor(ACCENT);
        brief.setBackground(interactiveSurface(washAccent,14));
        add(body,brief,14);
        brief.setEnabled(lastFailure==null);
        if(shown>0) add(body,list,6);
    }

    /** FreeMesh zero-cost status (read-only; confirmations and AUTO_FREE are owner actions on your workstation). */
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
        banner(body, "FreeMesh", FreeMeshSummary.summary(usable, total, "ready".equals(mesh.optString("localFallback")), totals==null ? 0 : totals.optLong("requestsToday")), MUTED, washAccent);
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
        TextView titleView=text(title, 16, FG);
        titleView.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        card.addView(titleView);
        add(card,text(detail, 14, MUTED),5);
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
        if(activeTab==1 && onTab) renderCurrentTab(false);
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

    /** The Host lets a phone launch only local, tool-free inference; anything else waits for the workstation. Asked once per message. */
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
            if(kindOf(e)!=HostExchange.Failure.AUTH) dialogBuilder().setTitle(turn.label()).setMessage(turn.text()).setPositiveButton("OK",null).show();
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
        bubble.setBackground(surface(user ? washAccent : PANEL, 16));
        bubble.setPadding(dp(12), dp(8), dp(12), dp(8));
        TextView from=text(sender, 13, user ? ACCENT : SUCCESS);
        from.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        bubble.addView(from);
        if(label!=null) bubble.addView(text(label, 12, labelColor));
        TextView content=text(body, 16, FG);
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
        add(row, button("View workstation tasks", false, v -> changeTab(0)), 8);
        if(turn.state==ChatTurn.State.OUTCOME_UNKNOWN && !turn.released)
            add(row, button("Send a new message anyway…", false, v -> dialogBuilder()
                    .setTitle("Send a new message?")
                    .setMessage("The earlier message may already have run on the workstation. Bunny A could not confirm it and did not send it again. A new message is a separate request: if the earlier one ran, both will have run.")
                    .setNegativeButton("Keep waiting", null)
                    .setPositiveButton("I understand", (d, w) -> { turn.release(); chatChanged(); }).show()), 8);
        return row;
    }

    private ChatTurn followed() { for(ChatTurn t : chat.turns) if(t.following()) return t; return null; }

    private EditText chatInput;
    private void showChatTab() {
        boolean reading=chatInput!=null && chatInput.isAttachedToWindow();
        boolean focused=reading && chatInput.hasFocus();
        int selection=focused ? chatInput.getSelectionStart() : chatDraft.length();
        boolean atEnd=!reading || !scroll.canScrollVertically(1);
        LinearLayout body=page("Chat",true);
        add(body,text("Local replies only. Tools and approvals stay on your workstation.",14,MUTED),5);
        LinearLayout chatBox=new LinearLayout(this);
        chatBox.setOrientation(LinearLayout.VERTICAL);
        if(chat.turns.isEmpty()) {
            chatBox.addView(new BunnyScene(this,darkNow(),true),-1,dp(145));
            centered(chatBox,heading("What’s on your mind?",21),10);
            centered(chatBox,text("Try a starting point or write your own.",14,MUTED),5);
            String[] starters={"Help me plan my day","Draft a short reply","Explain a concept"};
            for(String prompt:starters) {
                Button suggestion=button(prompt,false,v -> {
                    if(chatDraft.trim().isEmpty()) {
                        chatInput.setText(prompt+" ");
                        chatInput.setSelection(chatInput.length());
                    }
                    chatInput.requestFocus();
                    getSystemService(InputMethodManager.class).showSoftInput(chatInput,InputMethodManager.SHOW_IMPLICIT);
                });
                suggestion.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
                suggestion.setCompoundDrawablesRelative(null,null,icon(R.drawable.ic_plus,ACCENT,18),null);
                add(chatBox,suggestion,10);
            }
        }
        for(ChatTurn turn : chat.turns) {
            String said=turn.prompt!=null ? turn.prompt : "Message sent at " + DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(turn.sentAt)) + ". Its text is not kept on this phone after Bunny A restarts.";
            add(chatBox, bubble("You", said, true, null, MUTED), 6);
            LinearLayout reply=bubble(turn.sender, turn.text(), false, turn.label() + (turn.checking ? " · checking the workstation…" : ""), labelColor(turn));
            if(turn.state==ChatTurn.State.OUTCOME_UNKNOWN || turn.state==ChatTurn.State.RECONCILED) reply.addView(recoveryActions(turn));
            add(chatBox, reply, 6);
        }
        add(body, chatBox, 14);

        EditText input=new EditText(this);
        chatInput=input;
        input.setHint("Message Bunny");
        input.setContentDescription("Message");
        input.setTextColor(FG);
        input.setHintTextColor(MUTED);
        input.setBackground(null);
        input.setTextSize(16);
        input.setPadding(dp(10),dp(9),dp(10),dp(9));
        input.setMinHeight(dp(48));
        input.setMaxLines(4);
        input.setText(chatDraft);
        input.setSelection(Math.max(0,Math.min(selection,chatDraft.length())));
        LinearLayout actions=horizontal();
        actions.setBackground(surface(ELEVATED,24));
        actions.setPadding(dp(6),dp(5),dp(6),dp(5));
        actions.addView(input,flex());
        ChatTurn open=chat.blocking();
        ImageButton send=iconButton(R.drawable.ic_send,"Send message",v -> sendChat(chatDraft.trim()));
        send.setBackground(interactiveSurface(ACCENT,24));
        send.setImageDrawable(icon(R.drawable.ic_send,palette.onAccent,22));
        Runnable enabled=() -> {
            boolean ready=open==null && lastFailure==null && !chatDraft.trim().isEmpty();
            send.setEnabled(ready);
            send.setAlpha(ready ? 1f : .42f);
        };
        enabled.run();
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s,int a,int b,int c) {}
            @Override public void onTextChanged(CharSequence s,int a,int b,int c) {}
            @Override public void afterTextChanged(Editable s) { chatDraft=s.toString(); enabled.run(); }
        });
        if(followed()!=null) {
            actions.addView(smallButton("Stop",DANGER,v -> {
                ChatTurn t=followed();
                if(t==null) return;
                try { runCommand("stop",new JSONObject().put("id",t.taskId),null); } catch(org.json.JSONException ignored) {}
            }));
        } else actions.addView(send,dp(48),dp(48));
        LinearLayout.LayoutParams dock=new LinearLayout.LayoutParams(-1,-2);
        dock.setMargins(dp(16),dp(6),dp(16),dp(10));
        root.addView(actions,root.getChildCount()-1,dock);
        if(focused) input.requestFocus();
        if(!chat.turns.isEmpty() && atEnd) {
            ScrollView target=scroll;
            target.post(() -> target.scrollTo(0,target.getChildAt(0).getHeight()));
        }
    }

    // ==========================================
    // BUNNY SKYDRIVE (LOCAL-FIRST PRIVATE CLOUD)
    // ==========================================

    private boolean filesLoaded, filesLoading, saving, editable;
    private String fileDraft="", fileError="";

    // Hold editor text only across configuration changes, never in persisted instance state.
    private static final class OpenFile {
        final String host,folder,path,version,original,draft;
        OpenFile(NativeCompanionActivity a) {
            host=a.session.hostId;
            folder=a.skyDrivePath;
            path=a.skyDriveSelectedFile;
            version=a.skyDriveSelectedSha;
            original=a.skyDriveFileContent;
            draft=a.fileDraft;
        }
    }

    @Override public Object onRetainNonConfigurationInstance() {
        return session!=null && editable && !skyDriveSelectedFile.isEmpty() ? new OpenFile(this) : null;
    }

    private void restoreFile(Object prior) {
        if(!(prior instanceof OpenFile)) return;
        OpenFile file=(OpenFile)prior;
        if(!session.hostId.equals(file.host)) return;
        skyDrivePath=file.folder;
        skyDriveSelectedFile=file.path;
        skyDriveSelectedSha=file.version;
        skyDriveFileContent=file.original;
        fileDraft=file.draft;
        editable=true;
    }

    private int fileGeneration;

    private void reloadFiles() {
        filesLoaded=false;
        if(onTab && activeTab==2) renderCurrentTab(true);
    }

    private void loadSkyDrive(String path) {
        if(filesLoading || session==null) return;
        skyDrivePath=path;
        filesLoading=true;
        fileError="";
        final int generation=++fileGeneration;
        final boolean trash=skyDriveShowTrash;
        JSONObject args=new JSONObject();
        try { if(!trash) args.put("path",path); }
        catch(org.json.JSONException e) { throw new IllegalStateException(e); }
        runCommand(trash ? "skydrive.trash.list" : "skydrive.list",args,UUID.randomUUID().toString(),epoch(),r -> {
            if(generation!=fileGeneration) return;
            JSONObject data=r.optJSONObject("data");
            JSONArray items=(data==null ? r : data).optJSONArray(trash ? "items" : "entries");
            skyDriveEntries=items==null ? new JSONArray() : items;
            fileError=items==null ? "The workstation returned an incomplete list." : "";
            finishList();
        },e -> {
            if(generation!=fileGeneration) return;
            fileError=e instanceof HostExchange.Failure ? e.getMessage() : "Couldn’t load files.";
            finishList();
        });
    }

    private void finishList() {
        filesLoading=false;
        filesLoaded=true;
        if(onTab && activeTab==2) renderCurrentTab(true);
    }

    private void browse(String path,boolean trash) {
        fileGeneration++;
        filesLoading=false;
        skyDrivePath=path;
        skyDriveShowTrash=trash;
        skyDriveSelectedFile="";
        skyDriveSelectedSha="";
        skyDriveFileContent="";
        fileDraft="";
        if(scroll!=null) scroll.scrollTo(0,0);
        reloadFiles();
    }

    private void createItem(boolean folder) {
        final String path=skyDrivePath;
        EditText name=new EditText(this);
        name.setSingleLine();
        name.setTextColor(FG);
        name.setHintTextColor(MUTED);
        name.setHint(folder ? "Folder name" : "Note name");
        name.setMinHeight(dp(52));
        name.setPadding(dp(20),dp(10),dp(20),dp(10));
        AlertDialog dialog=dialogBuilder().setTitle(folder ? "New folder" : "New note")
                .setView(name).setNegativeButton("Cancel",null).setPositiveButton("Create",null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String n=name.getText().toString().trim();
            if(!CompanionUi.validName(n)) { name.setError("Enter one name without slashes"); return; }
            if(!folder && !n.contains(".")) n+=".md";
            for(int i=0;i<skyDriveEntries.length();i++) {
                JSONObject item=skyDriveEntries.optJSONObject(i);
                if(item!=null && n.equalsIgnoreCase(item.optString("name"))) {
                    name.setError("This name is already in use");
                    return;
                }
            }
            String target=path.isEmpty() ? n : path+"/"+n;
            try {
                JSONObject data=new JSONObject().put("path",target);
                if(!folder) data.put("content","# "+n+"\n\n").put("encoding","utf8");
                runCommand(folder ? "skydrive.mkdir" : "skydrive.write",data,r -> reloadFiles());
                dialog.dismiss();
            } catch(org.json.JSONException e) { name.setError("Check the name"); }
        });
    }

    private void openFile(String path) {
        int generation=++fileGeneration;
        try {
            runCommand("skydrive.read",new JSONObject().put("path",path),res -> {
                if(generation!=fileGeneration || !onTab || activeTab!=2) return;
                JSONObject d=res.optJSONObject("data");
                if(d==null) d=res;
                skyDriveSelectedFile=path;
                skyDriveSelectedSha=d.optString("sha256","");
                editable=CompanionUi.canEdit(d.optString("encoding"),skyDriveSelectedSha,d.opt("content") instanceof String);
                skyDriveFileContent=editable ? d.optString("content") : "";
                fileDraft=skyDriveFileContent;
                scroll.scrollTo(0,0);
                renderCurrentTab(true);
            });
        } catch(org.json.JSONException e) { throw new IllegalStateException(e); }
    }

    private void closeFile() {
        if(saving) return;
        if(fileDraft.equals(skyDriveFileContent)) browse(skyDrivePath,false);
        else dialogBuilder().setTitle("Discard your edits?")
                .setMessage("This version hasn’t been saved to your workstation.")
                .setNegativeButton("Keep editing",null)
                .setPositiveButton("Discard",(d,w) -> browse(skyDrivePath,false)).show();
    }

    private void showFile(LinearLayout body) {
        String path=skyDriveSelectedFile;
        Button back=button("Back to files",false,v -> closeFile());
        back.setCompoundDrawablesRelative(icon(R.drawable.ic_back,ACCENT,20),null,null,null);
        add(body,back,10);
        add(body,heading(path,17),16);
        if(editable) {
            EditText editor=new EditText(this);
            editor.setTextColor(FG);
            editor.setBackground(surface(ELEVATED));
            editor.setPadding(dp(14),dp(14),dp(14),dp(14));
            editor.setGravity(Gravity.TOP|Gravity.START);
            editor.setMinLines(5);
            editor.setContentDescription("Edit "+path);
            editor.setText(fileDraft);
            editor.setEnabled(!saving);
            add(body,editor,12);
            Button save=button(saving ? "Saving…" : "Save version",true,v -> {
                if(saving || fileDraft.equals(skyDriveFileContent)) return;
                saving=true;
                editor.setEnabled(false);
                v.setEnabled(false);
                ((Button)v).setText("Saving…");
                try {
                    JSONObject payload=new JSONObject().put("path",path).put("content",fileDraft)
                            .put("encoding","utf8").put("expectedSha256",skyDriveSelectedSha);
                    runCommand("skydrive.write",payload,UUID.randomUUID().toString(),epoch(),r -> {
                        saving=false;
                        skyDriveSelectedFile="";
                        fileDraft=skyDriveFileContent=skyDriveSelectedSha="";
                        Toast.makeText(this,"Version saved",Toast.LENGTH_SHORT).show();
                        reloadFiles();
                    },e -> {
                        saving=false;
                        if(onTab && activeTab==2) renderCurrentTab(true);
                        if(kindOf(e)!=HostExchange.Failure.AUTH)
                            dialogBuilder().setTitle("Save not confirmed").setMessage(e.getMessage())
                                    .setPositiveButton("OK",null).show();
                    });
                } catch(org.json.JSONException e) { throw new IllegalStateException(e); }
            });
            Runnable update=() -> {
                save.setEnabled(!saving && !fileDraft.equals(skyDriveFileContent));
                save.setAlpha(save.isEnabled()?1f:.5f);
            };
            editor.addTextChangedListener(new TextWatcher() {
                public void beforeTextChanged(CharSequence s,int a,int b,int c) {}
                public void onTextChanged(CharSequence s,int a,int b,int c) {}
                public void afterTextChanged(Editable s) { fileDraft=s.toString(); update.run(); }
            });
            update.run();
            add(body,save,12);
        } else add(body,text("Open this file on your workstation. Only versioned text files can be edited here.",15,MUTED),14);
        Button trash=smallButton("Move to trash",DANGER,v -> {
            if(saving) return;
            dialogBuilder().setTitle("Move to trash?")
                    .setMessage(path+" will move to trash. Any unsaved edits will be lost.")
                    .setNegativeButton("Cancel",null).setPositiveButton("Move to trash",(d,w) -> {
                        try { runCommand("skydrive.delete",new JSONObject().put("path",path),r -> browse(skyDrivePath,false)); }
                        catch(org.json.JSONException e) { throw new IllegalStateException(e); }
                    }).show();
        });
        trash.setEnabled(!saving);
        add(body,trash,10);
    }

    private void showSkyDriveTab() {
        LinearLayout body=page(skyDriveShowTrash ? "Trash" : "Files",true);
        if(!skyDriveSelectedFile.isEmpty()) { showFile(body); return; }
        if(!filesLoaded && !filesLoading && lastFailure==null) loadSkyDrive(skyDrivePath);
        if(!skyDriveShowTrash) {
            add(body,text(skyDrivePath.isEmpty() ? "On your workstation" : "/"+skyDrivePath,14,MUTED),4);
        }
        LinearLayout actions=horizontal();
        if(!skyDriveShowTrash && !skyDrivePath.isEmpty()) {
            actions.addView(iconButton(R.drawable.ic_back,"Parent folder",v -> browse(CompanionUi.parent(skyDrivePath),false)),dp(48),dp(48));
        }
        if(!skyDriveShowTrash) {
            Button create=button("New",true,v -> dialogBuilder().setTitle("Create in Files")
                    .setItems(new String[]{"Folder","Note"},(d,w) -> createItem(w==0)).show());
            create.setEnabled(lastFailure==null && filesLoaded && !filesLoading && fileError.isEmpty());
            create.setCompoundDrawablesRelative(icon(R.drawable.ic_plus,palette.onAccent,18),null,null,null);
            actions.addView(create,flex());
        }
        LinearLayout.LayoutParams tp=flex();
        if(!skyDriveShowTrash) tp.setMarginStart(dp(10));
        actions.addView(button(skyDriveShowTrash ? "Back to files" : "Trash",false,
                v -> browse(skyDrivePath,!skyDriveShowTrash)),tp);
        add(body,actions,16);
        if(!filesLoaded && lastFailure!=null) return;
        if(filesLoading) { add(body,text("Loading…",15,MUTED),20); return; }
        if(!fileError.isEmpty()) {
            banner(body,"Couldn’t load files",fileError,WARN,washWarn);
            add(body,button("Try again",false,v -> reloadFiles()),10);
            return;
        }
        if(skyDriveEntries.length()==0) {
            LinearLayout empty=panel();
            ImageView folder=new ImageView(this);
            folder.setImageDrawable(icon(R.drawable.ic_folder,ACCENT,40));
            LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(dp(56),dp(56));
            lp.gravity=Gravity.CENTER_HORIZONTAL;
            empty.addView(folder,lp);
            centered(empty,heading(skyDriveShowTrash ? "Trash is empty" : "No files yet",19),8);
            if(!skyDriveShowTrash) centered(empty,text("Use New to create a folder or note.",14,MUTED),6);
            add(body,empty,18);
            return;
        }
        add(body,text(CompanionUi.count(skyDriveEntries.length(),"item"),14,MUTED),18);
        for(int i=0;i<skyDriveEntries.length();i++) {
            JSONObject e=skyDriveEntries.optJSONObject(i);
            if(e==null) continue;
            if(skyDriveShowTrash) {
                LinearLayout row=panel();
                row.addView(text(e.optString("originalPath"),15,FG));
                add(row,smallButton("Restore",SUCCESS,v -> {
                    try { runCommand("skydrive.trash.restore",new JSONObject().put("trashId",e.optString("id")),r -> reloadFiles()); }
                    catch(org.json.JSONException ex) { throw new IllegalStateException(ex); }
                }),8);
                add(body,row,8);
                continue;
            }
            String path=e.optString("path");
            boolean dir="folder".equals(e.optString("kind"));
            Button item=button(e.optString("name",path)+(dir ? "" : "   ·   "+CompanionUi.size(e.optLong("size"))),false,v -> {
                if(dir) browse(path,false); else openFile(path);
            });
            item.setCompoundDrawablesRelative(icon(dir?R.drawable.ic_folder:R.drawable.ic_note,ACCENT,22),null,null,null);
            item.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);
            item.setCompoundDrawablePadding(dp(12));
            item.setMinHeight(dp(60));
            add(body,item,8);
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

    private boolean detailsVisible, modelsVisible;
    private void showSystemTab() {
        LinearLayout body=page("Settings",true);
        LinearLayout card=panel();
        TextView computer=heading("Workstation",17);
        computer.setCompoundDrawablesRelative(icon(R.drawable.ic_computer,ACCENT,22),null,null,null);
        computer.setCompoundDrawablePadding(dp(9));
        card.addView(computer);
        add(card,text(session.origin,14,FG),10);
        statusView=text(statusLine(),13,lastFailure==null ? MUTED : WARN);
        add(card,statusView,4);
        add(card,smallButton(detailsVisible ? "Hide connection details" : "Connection details",ACCENT,v -> {
            detailsVisible=!detailsVisible;
            renderCurrentTab(true);
        }),14);
        if(detailsVisible) {
            row(card,"Pinned workstation identity",session.hostId,FG);
            JSONObject identity=snapshot.optJSONObject("hostIdentity");
            row(card,"Session after last restart",identity==null ? "Unknown" : identity.optString("epoch","Unknown"),FG);
            row(card,"Updates",streamLive ? "Live events with a state check every 25 seconds." :
                    "Checking regularly over HTTPS while reconnecting to live updates.",MUTED);
            row(card,"Permissions","Bunny requests internet access. Android manages local network access separately.",MUTED);
            add(card,button("Test connection",false,v -> {
                schedulePoll(0);
                if(!streamLive) { stopEventStream(); streamFailures=0; startEventStream(); }
                statusView.setText("Checking workstation…");
            }),12);
        }
        add(body,card,14);
        appearanceSection(body);
        if(snapshot.optJSONObject("freeMesh")!=null) {
            Button models=button(modelsVisible ? "Hide model availability" : "Model availability",false,v -> {
                modelsVisible=!modelsVisible;
                renderCurrentTab(true);
            });
            add(body,models,14);
            if(modelsVisible) showFreeMesh(body);
        }
        add(body, smallButton("Unpair this phone", DANGER, v -> dialogBuilder()
                .setTitle("Revoke this phone?")
                .setMessage("The workstation invalidates this phone's credential now, and the phone erases its Android Keystore key.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Revoke", (dialog, which) -> revoke())
                .show()), 12);
    }

    private void forgetLocally() {
        stopEventStream();
        boolean cleared=store.clear();
        session=null; snapshot=null; lastFailure=null; chatDraft=""; chat.turns.clear(); saveChat();
        pairing(cleared ? null : "This phone could not confirm erasing its local key. Clear Bunny A's app data in Android Settings to finish.");
    }

    private void offline() {
        main.removeCallbacks(poll);
        stopEventStream();
        secure(false);
        int kind=lastFailure==null ? HostExchange.Failure.NETWORK : lastFailure.kind;
        boolean terminal=kind==HostExchange.Failure.AUTH || kind==HostExchange.Failure.IDENTITY;
        LinearLayout body=page(kind==HostExchange.Failure.AUTH ? "Pair again" : kind==HostExchange.Failure.IDENTITY ? "Workstation changed" : "Connection unavailable");
        add(body, text(lastFailure==null ? "The workstation could not be reached." : lastFailure.getMessage(), 15, terminal ? WARN : MUTED), 16);
        if(!terminal) add(body,text("Bunny will reconnect automatically.",14,MUTED),8);
        add(body, button("Retry now", !terminal, v -> { lastFailure=null; streamFailures=0; loading("Connecting securely to workstation…"); schedulePoll(0); startEventStream(); }), 24);
        add(body, button("Forget this connection", terminal, v -> dialogBuilder()
                .setTitle("Forget this pairing?")
                .setMessage("Removes this phone's credential and its Android Keystore key. Revoke the device on your workstation too if it is still listed.")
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
                    session=null; snapshot=null; lastFailure=null; chatDraft=""; chat.turns.clear(); saveChat();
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
        if(onTab && activeTab==2 && !skyDriveSelectedFile.isEmpty()) closeFile();
        else if(onTab && activeTab==2 && skyDriveShowTrash) browse(skyDrivePath,false);
        else if(onTab && activeTab==2 && !skyDrivePath.isEmpty()) browse(CompanionUi.parent(skyDrivePath),false);
        else if(onTab && activeTab!=0) {
            changeTab(0);
        } else if(Build.VERSION.SDK_INT>=33) {
            // The registered callback replaces the system's default, so do what it does: a task root goes to the background.
            if(isTaskRoot()) moveTaskToBack(false); else finish();
        } else {
            super.onBackPressed();
        }
    }
}
