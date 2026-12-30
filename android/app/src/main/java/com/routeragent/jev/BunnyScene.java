package com.routeragent.jev;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.View;

/** A small illustration for the quiet work list and first conversation. */
final class BunnyScene extends View {
    private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path hill = new Path();
    private final boolean night, awake;
    BunnyScene(Context context, boolean night, boolean awake) {
        super(context);
        this.night = night;
        this.awake = awake;
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }
    private void oval(Canvas c,float x,float y,float w,float h,int color) {
        ink.setColor(color);
        c.drawOval(x-w,y-h,x+w,y+h,ink);
    }
    private void star(Canvas c,float x,float y,float size,int color) {
        c.save();
        c.translate(x,y);
        c.rotate(45);
        ink.setColor(color);
        c.drawRoundRect(-size,-size,size,size,size*.3f,size*.3f,ink);
        c.restore();
    }
    @Override protected void onDraw(Canvas c) {
        float scale = Math.min(getWidth()/310f,getHeight()/158f);
        c.save();
        c.translate(getWidth()/2f, getHeight()/2f);
        c.scale(scale,scale);
        c.translate(-155,-79);
        int far=night?0xff283660:0xffd6e4ff, near=night?0xff384d85:0xffb3cbff;
        int blue=night?0xffa7c6ff:0xff557dda;
        oval(c,156,81,101,68,night?0xff1e2b50:0xffe4edff);
        oval(c,221,41,14,14,0xffffcf7a);
        oval(c,210,63,21,6,far);
        oval(c,210,60,9,8,far);
        oval(c,70,81,29,7,far);
        oval(c,76,76,13,11,far);
        oval(c,65,78,8,8,far);
        star(c,55,44,4,blue);
        star(c,94,26,3,0xffffb955);
        star(c,253,73,4,blue);
        star(c,270,49,2,blue);
        star(c,34,94,2,blue);
        oval(c,95,60,2,2,blue);
        oval(c,198,18,2,2,blue);
        hill.rewind();
        hill.moveTo(17,126);
        hill.quadTo(55,78,135,116);
        hill.quadTo(226,66,294,124);
        hill.quadTo(178,158,17,126);
        ink.setColor(far);
        c.drawPath(hill,ink);
        oval(c,156,128,109,15,near);
        oval(c,155,131,67,6,night?0xff263c66:0xff91afe8);
        for (int dir : new int[]{-1,1}) {
            int x=155+dir*22;
            c.save();
            c.rotate(dir*15,x,70);
            oval(c,x,57,14,37,Color.WHITE);
            oval(c,x,56,6,25,0xff76cec6);
            c.restore();
        }
        oval(c,155,94,52,37,Color.WHITE);
        for (int dir : new int[]{-1,1}) {
            int x=155+dir*18;
            ink.setColor(0xff1e293b);
            if (awake) c.drawCircle(x,94,4.5f,ink);
            else {
                ink.setStyle(Paint.Style.STROKE);
                ink.setStrokeWidth(3.5f);
                ink.setStrokeCap(Paint.Cap.ROUND);
                c.drawArc(x-6,89,x+6,98,12,156,false,ink);
                ink.setStyle(Paint.Style.FILL);
            }
            oval(c,155+dir*33,103,7,3.5f,0xffffc5c6);
            oval(c,155+dir*30,126,13,8,0xffe7eeff);
            oval(c,155+dir*30,124,12,7,Color.WHITE);
        }
        oval(c,155,102,3,2,0xff1e293b);
        c.restore();
    }
}
