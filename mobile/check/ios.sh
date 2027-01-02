# Install the self-check build on an iPhone simulator and wait for its report.
app=com.hozaifamoustafa.closet; mkdir -p check/out
phone=$(xcrun simctl list devices available | grep -E '^ +iPhone' | head -1 | grep -oE '[0-9A-F-]{36}'); xcrun simctl boot "$phone"; xcrun simctl bootstatus "$phone" -b >/dev/null
xcrun simctl install "$phone" "$1" && xcrun simctl launch "$phone" $app
home=$(xcrun simctl get_app_container "$phone" $app data)
for i in $(seq 60); do sleep 5; cp "$home/Documents/check.json" check/out/ 2>/dev/null; grep -q '"done":true' check/out/check.json 2>/dev/null && break; done
xcrun simctl io "$phone" screenshot check/out/screen.png; sips -s format jpeg -Z 1400 check/out/screen.png --out check/out/screen.jpg >/dev/null; xcrun simctl spawn "$phone" log show --last 5m --predicate 'process == "App"' --style compact 2>/dev/null | grep -iE "error|fault|js" | tail -100 > check/out/log.txt
xcrun simctl shutdown "$phone" # the 3D figure would keep slowing the next build
node check/report.mjs
