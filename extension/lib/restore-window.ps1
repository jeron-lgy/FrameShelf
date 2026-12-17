param([int]$Renderer, [string]$Coordinates, [string]$Caption, [switch]$ObserveOnly, [switch]$Recover, [string]$Layout = "", [long]$Deadline = 0)
$ErrorActionPreference = 'Stop'
$Layout = $Layout.TrimStart('@')
$Left, $Top = $Coordinates.Substring(1).Split(',')
# Restrict repositioning to this renderer's own AE host.
$processes = @{}
Get-CimInstance Win32_Process -Filter "Name='CEPHtmlEngine.exe' OR Name='AfterFX.exe'" -Property Name,ProcessId,ParentProcessId | ForEach-Object {
    $processes[[int]$_.ProcessId] = $_
}
$owner = $processes[$Renderer]
for ($level = 0; $level -lt 5 -and $owner.Name -eq 'CEPHtmlEngine.exe'; $level++) {
    $owner = $processes[[int]$owner.ParentProcessId]
}
if ($owner.Name -ne 'AfterFX.exe') { throw 'No AE host for this window.' }
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FrameShelfWindow {
    public delegate bool Visit(IntPtr window, IntPtr arg);
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit visitor, IntPtr arg);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point origin);
    delegate bool MonitorVisitor(IntPtr monitor, IntPtr dc, ref Rect bounds, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorVisitor visitor, IntPtr data);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(int action, int param, out Rect area, int flags);
    static System.Collections.Generic.List<Rect> Screens() {
        var screens = new System.Collections.Generic.List<Rect>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr dc, ref Rect area, IntPtr data) {
            screens.Add(area);
            return true;
        }, IntPtr.Zero);
        return screens;
    }
    static string LayoutId() {
        var parts = Screens().ConvertAll(r => r.left + ":" + r.top + ":" + r.right + ":" + r.bottom);
        parts.Sort(StringComparer.Ordinal);
        return String.Join("|", parts.ToArray());
    }
    static bool Accessible(int left, int top, int width) {
        return Screens().Exists(r => top >= r.top - 12 && top + 64 < r.bottom &&
            Math.Min(left + width, r.right) - Math.Max(left, r.left) >= Math.Min(width - 24, 240));
    }
    static void Move(IntPtr target, int left, int top) {
        if (!SetWindowPos(target, IntPtr.Zero, left, top, 0, 0, 0x215)) throw new Exception("Window move failed");
    }
    static void ReturnToPrimary(IntPtr target, int width) {
        Rect work;
        if (!SystemParametersInfo(48, 0, out work, 0)) throw new Exception("No desktop work area");
        Move(target, Math.Max(work.left + 32, work.right - width - 80), work.top + 160);
    }
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    public static void Track(int renderer, uint host, string caption, int x, int y, bool observeOnly, bool recover, string layout, long deadline) {
        var process = System.Diagnostics.Process.GetProcessById(renderer);
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var target = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr arg) {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != host) return true;
            var text = new StringBuilder(256);
            GetWindowText(window, text, text.Capacity);
            if (text.ToString() != caption) return true;
            target = window;
            return false;
        }, IntPtr.Zero);
        if (target == IntPtr.Zero) throw new Exception("Frame Shelf window not found");
        Rect bounds;
        Point origin = new Point();
        if (!GetWindowRect(target, out bounds) || !ClientToScreen(target, ref origin)) return;
        int left = x + bounds.left - origin.x, top = y + bounds.top - origin.y;
        int width = bounds.right - bounds.left;
        var currentLayout = LayoutId();
        var late = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() > deadline;
        bool skipInitial = false;
        if (recover || (!Accessible(bounds.left, bounds.top, width) && GetAsyncKeyState(1) >= 0)) {
            ReturnToPrimary(target, width);
            Console.WriteLine("event:returned-to-primary");
        } else if (late || observeOnly || GetAsyncKeyState(1) < 0) {
            skipInitial = late && !observeOnly;
            Console.WriteLine(late ? "event:late-restore-skipped" : "event:observe-only");
        } else if (layout != currentLayout || !Accessible(left, top, width)) {
            ReturnToPrimary(target, width);
            Console.WriteLine("event:layout-changed");
        } else if (x != origin.x || y != origin.y) {
            Move(target, left, top);
            Console.WriteLine("event:restored");
        }
        if (recover) {
            Point actual = new Point();
            if (ClientToScreen(target, ref actual)) Console.WriteLine(actual.x + "," + actual.y + "," + currentLayout);
            return;
        }
        // CEP may report stale screenX/Y after a native title-bar drag.
        Point last = origin;
        bool first = !skipInitial, hidden = false;
        int outside = 0;
        do {
            uint pid;
            GetWindowThreadProcessId(target, out pid);
            if (pid != host) break;
            Point point = new Point();
            bool inactive = !IsWindowVisible(target) || IsIconic(target);
            if (inactive != hidden) Console.WriteLine(inactive ? "event:hidden" : "event:visible");
            hidden = inactive;
            if (hidden || GetAsyncKeyState(1) < 0 || !GetWindowRect(target, out bounds)) continue;
            width = bounds.right - bounds.left;
            if (!Accessible(bounds.left, bounds.top, width)) {
                if (++outside == 4) {
                    ReturnToPrimary(target, width);
                    Console.WriteLine("event:offscreen-recovered");
                }
                continue;
            }
            outside = 0;
            if (!ClientToScreen(target, ref point)) continue;
            var nextLayout = LayoutId();
            if (!first && point.x == last.x && point.y == last.y && currentLayout == nextLayout) continue;
            currentLayout = nextLayout;
            Console.WriteLine(point.x + "," + point.y + "," + currentLayout);
            last = point;
            first = false;
        } while (!process.WaitForExit(400));
    }
}
"@
[FrameShelfWindow]::Track($Renderer, $owner.ProcessId, $Caption, $Left, $Top, $ObserveOnly.IsPresent, $Recover.IsPresent, $Layout, $Deadline)
