#!/bin/bash
# Runs the check on this Mac every six hours, from its own clone. Run it again to update the schedule.
# To remove it: launchctl bootout gui/$UID/dev.gmh.unannounced
set -euo pipefail
label="dev.gmh.unannounced"
clone="$HOME/.local/share/unannounced/repo"
plist="$HOME/Library/LaunchAgents/$label.plist"
source="$(git -C "$(dirname "$0")/.." remote get-url origin)"

if [ ! -d "$clone/.git" ]; then git clone --quiet "$source" "$clone"; fi
for key in user.name user.email; do
  git -C "$clone" config "$key" "$(git -C "$(dirname "$0")/.." config "$key")"
done

times=""
for hour in 0 6 12 18; do
  times+="<dict><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>17</integer></dict>"
done
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$clone/scripts/job.sh</string></array>
  <key>StartCalendarInterval</key><array>$times</array>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/unannounced.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/unannounced.log</string>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
PLIST
plutil -lint -s "$plist"
launchctl bootout "gui/$UID/$label" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$plist"
echo "Installed. Runs at 00:17, 06:17, 12:17 and 18:17."
