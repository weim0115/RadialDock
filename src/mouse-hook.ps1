Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class MouseHookRunner {
  private const int WH_MOUSE_LL = 14;
  private const int WM_MBUTTONDOWN = 0x0207;
  private const int WM_MBUTTONUP = 0x0208;
  private const int WM_XBUTTONDOWN = 0x020B;
  private const int WM_XBUTTONUP = 0x020C;
  private const int WM_MOUSEWHEEL = 0x020A;
  private const int VK_CONTROL = 0x11;
  private const int VK_MENU = 0x12;
  private const int VK_SHIFT = 0x10;
  private const int VK_LWIN = 0x5B;
  private const int VK_RWIN = 0x5C;

  private static LowLevelMouseProc proc = HookCallback;
  private static IntPtr hookId = IntPtr.Zero;

  public static void Main() {
    hookId = SetHook(proc);
    Application.Run();
    UnhookWindowsHookEx(hookId);
  }

  private static IntPtr SetHook(LowLevelMouseProc proc) {
    using (Process curProcess = Process.GetCurrentProcess())
    using (ProcessModule curModule = curProcess.MainModule) {
      return SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(curModule.ModuleName), 0);
    }
  }

  private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

  private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int message = wParam.ToInt32();
      MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
      string mouse = "";

      if (message == WM_MBUTTONDOWN || message == WM_MBUTTONUP) {
        mouse = "Mouse Middle" + (message == WM_MBUTTONUP ? " Up" : "");
      } else if (message == WM_XBUTTONDOWN || message == WM_XBUTTONUP) {
        int xButton = (data.mouseData >> 16) & 0xffff;
        mouse = (xButton == 1 ? "Mouse Back" : "Mouse Forward") + (message == WM_XBUTTONUP ? " Up" : "");
      } else if (message == WM_MOUSEWHEEL) {
        short delta = unchecked((short)((data.mouseData >> 16) & 0xffff));
        mouse = delta > 0 ? "Mouse Wheel Up" : "Mouse Wheel Down";
      }

      if (mouse.Length > 0) {
        Console.WriteLine(Modifiers() + mouse);
        Console.Out.Flush();
      }
    }
    return CallNextHookEx(hookId, nCode, wParam, lParam);
  }

  private static string Modifiers() {
    string text = "";
    if (Down(VK_CONTROL)) text += "Ctrl + ";
    if (Down(VK_MENU)) text += "Alt + ";
    if (Down(VK_SHIFT)) text += "Shift + ";
    if (Down(VK_LWIN) || Down(VK_RWIN)) text += "Meta + ";
    return text;
  }

  private static bool Down(int key) {
    return (GetAsyncKeyState(key) & 0x8000) != 0;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int x;
    public int y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSLLHOOKSTRUCT {
    public POINT pt;
    public int mouseData;
    public int flags;
    public int time;
    public IntPtr dwExtraInfo;
  }

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);

  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);
}
"@

[MouseHookRunner]::Main()
