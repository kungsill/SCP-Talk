#Requires -RunAsAdministrator
# เลิกติดตั้ง SCP Talk จาก Windows: หยุดระบบ ลบงานใน Task Scheduler และกฎ Firewall
# ไม่ลบโฟลเดอร์ ข้อมูล หรือไฟล์สำรอง (ลบเองภายหลังถ้าแน่ใจ) และไม่แตะ cloudflared
$root = $PSScriptRoot
Get-ScheduledTask -TaskPath '\SCP Talk\' -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-ScheduledTask -InputObject $_ -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -InputObject $_ -Confirm:$false
}
Get-Process scptalk-server, livekit-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-NetFirewallRule -Group 'SCP Talk' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host "เลิกติดตั้งแล้ว ข้อมูลยังอยู่ที่ $root\data และ $root\backups" -ForegroundColor Yellow
