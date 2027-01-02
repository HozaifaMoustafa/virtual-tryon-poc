# Install the self-check build on the running emulator and wait for its report.
app=com.hozaifamoustafa.closet; mkdir -p check/out
adb install -r "$1" && adb logcat -c && adb shell am start -W -n $app/.MainActivity
for i in $(seq 60); do sleep 5; adb exec-out run-as $app cat files/check.json > check/out/check.json 2>/dev/null; grep -q '"done":true' check/out/check.json && break; done
adb exec-out screencap -p > check/out/screen.png; adb logcat -d | grep -iE "capacitor|chromium|AndroidRuntime" | tail -150 > check/out/log.txt
node check/report.mjs
