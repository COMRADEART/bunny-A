using System;
using System.Collections.Generic;

namespace BunnyA.Services;

public readonly record struct PxRect(int Left, int Top, int Right, int Bottom);

/// <summary>
/// APEX UIX-04: whether the notch should step aside for a fullscreen app (game, video, slideshow) on its monitor.
/// Pure: the window, monitor and shell facts come from the caller.
/// </summary>
public static class NotchFullscreen
{
    // SHQueryUserNotificationState values (shellapi.h).
    public const int QUNS_BUSY = 2, QUNS_RUNNING_D3D_FULL_SCREEN = 3, QUNS_PRESENTATION_MODE = 4;

    // The desktop and taskbar cover a monitor too, but they are not an app in fullscreen.
    private static readonly HashSet<string> ShellClasses = new(StringComparer.Ordinal) { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };

    public static bool ShouldYield(PxRect foreground, string foregroundClass, bool foregroundIsNotch, PxRect notchMonitor, int userNotificationState)
    {
        // Exclusive D3D fullscreen and presentation mode: Windows itself suppresses notifications; so does the notch.
        if (userNotificationState is QUNS_RUNNING_D3D_FULL_SCREEN or QUNS_PRESENTATION_MODE) return true;
        // Otherwise only when the shell agrees a fullscreen app is in front (QUNS_BUSY), and that app covers the notch's
        // own monitor: a maximized window with an auto-hide taskbar, or a fullscreen video on another screen, does not.
        if (userNotificationState != QUNS_BUSY || foregroundIsNotch || ShellClasses.Contains(foregroundClass)) return false;
        return foreground.Left <= notchMonitor.Left && foreground.Top <= notchMonitor.Top
            && foreground.Right >= notchMonitor.Right && foreground.Bottom >= notchMonitor.Bottom;
    }
}
