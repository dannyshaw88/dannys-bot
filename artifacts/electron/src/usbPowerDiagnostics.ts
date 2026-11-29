import { execFile } from "child_process";

// Read-only Windows queries. PnP status and device power capabilities do not
// themselves prove a port is suspended; unsupported WMI data is reported.
const WINDOWS_USB_QUERY = String.raw`
$ErrorActionPreference = 'Stop'
$result = [ordered]@{ devices = @(); powerManagement = @(); devicePowerData = @(); errors = @(); selectiveSuspend = $null }
try {
  $result.devices = @(Get-CimInstance Win32_PnPEntity | Where-Object {
    $_.PNPDeviceID -match '^(USB\\|USBSTOR\\)' -or $_.PNPClass -match '^(USB|AndroidUsbDevice)$'
  } | Select-Object Name, PNPDeviceID, PNPClass, Status, ConfigManagerErrorCode, PowerManagementSupported, PowerManagementCapabilities)
} catch { $result.errors += "PnP: $($_.Exception.Message)" }
try {
  $result.powerManagement = @(Get-CimInstance -Namespace root/wmi -ClassName MSPower_DeviceEnable |
    Where-Object { $_.InstanceName -match 'USB' } | Select-Object InstanceName, Active, Enable)
} catch { $result.errors += "WMI power-management capabilities: $($_.Exception.Message)" }
try {
  if (Get-Command Get-PnpDeviceProperty -ErrorAction SilentlyContinue) {
    $candidates = @($result.devices | Where-Object { $_.PNPClass -eq 'AndroidUsbDevice' -or $_.Name -match '(USB.*hub|hub.*USB|USB.*host controller)' })
    foreach ($device in ($candidates | Select-Object -First 40)) {
      try {
        $prop = Get-PnpDeviceProperty -InstanceId $device.PNPDeviceID -KeyName DEVPKEY_Device_PowerData -ErrorAction Stop
        $result.devicePowerData += @{ instanceId = $device.PNPDeviceID; type = $prop.Type; data = $prop.Data }
      } catch { $result.devicePowerData += @{ instanceId = $device.PNPDeviceID; error = $_.Exception.Message } }
    }
    if ($candidates.Count -gt 40) { $result.errors += "Device power data limited to 40 of $($candidates.Count) candidates" }
  } else { $result.errors += "Get-PnpDeviceProperty unavailable" }
} catch { $result.errors += "PnP power data: $($_.Exception.Message)" }
try {
  $result.selectiveSuspend = (& powercfg.exe /query SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { $result.errors += "powercfg exited $LASTEXITCODE" }
} catch { $result.errors += "powercfg: $($_.Exception.Message)" }
$result | ConvertTo-Json -Depth 5 -Compress
`;

type Runner = (callback: (error: Error | null, stdout: string, stderr: string) => void) => void;

export function createUsbPowerDiagnostics(options: {
  log: (message: string) => void;
  getIdleSeconds: () => number;
  run?: Runner;
}) {
  let running = false;
  const run: Runner = options.run ?? ((callback) => {
    execFile("powershell.exe", [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_USB_QUERY,
    ], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 }, callback);
  });
  function sample(reason: string) {
    if (running) {
      options.log(`[USB-POWER-DIAG] sample-skipped reason=${reason} previous-query-running`);
      return;
    }
    running = true;
    let idleSeconds: number | null = null;
    try { idleSeconds = options.getIdleSeconds(); } catch {}
    try {
      run((error, stdout, stderr) => {
        running = false;
        if (error) {
          options.log(`[USB-POWER-DIAG] ${JSON.stringify({ reason, idleSeconds, error: error.message, stderr: stderr.slice(0, 1000) })}`);
          return;
        }
        try {
          const snapshot = JSON.parse(stdout);
          options.log(`[USB-POWER-DIAG] ${JSON.stringify({ reason, idleSeconds, snapshot })}`);
        } catch {
          options.log(`[USB-POWER-DIAG] ${JSON.stringify({ reason, idleSeconds, error: "Invalid PowerShell output", output: stdout.slice(0, 1000), stderr: stderr.slice(0, 1000) })}`);
        }
      });
    } catch (error) {
      running = false;
      options.log(`[USB-POWER-DIAG] ${JSON.stringify({ reason, idleSeconds, error: String(error) })}`);
    }
  }
  return { sample };
}
