#!/bin/zsh
# Install (or reinstall) the launchd agent that keeps the LCD Rotator container running while you're logged in.
set -eu
repo=${0:A:h:h:h}
label=local.lcd-rotator
plist=~/Library/LaunchAgents/$label.plist
mkdir -p ~/Library/Logs
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$repo/scripts/service/run.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/lcd-rotator.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/lcd-rotator.log</string>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "installed $label (logs: ~/Library/Logs/lcd-rotator.log)"
