# Laptop companion

Your phone still takes the photos. The laptop receives each one over your Wi-Fi and keeps everything in a normal folder:

```
Pictures\Album Scans\scan_0001.jpg             straightened photo, full resolution, no filters
Pictures\Album Scans\originals\scan_0001.jpg   the untouched capture from the phone
Pictures\Album Scans\deleted\                  anything you delete goes here; nothing is destroyed
Pictures\Album Scans\scans.json                corners, rotation and dates
```

## Start it

1. Double-click `start.bat` in this folder. The first run installs two small packages.
2. If Windows Firewall asks, allow Node.js on **private networks**. If your Wi-Fi is set to "Public" in Windows, change it to "Private", or the phone can't connect.
3. A browser tab opens at `http://localhost:8080/laptop/desk/`. Keep it open while you scan: it shows the scans and saves the straightened JPEGs.
4. On your phone (same Wi-Fi), open the `https://192.168.x.x:8443/` address shown in the window, or scan the QR code.
   The first time, Chrome warns that the connection isn't private. That's because the laptop made its own certificate. Tap **Advanced**, then **Proceed**.
5. Tap **Start scanning**. The badge at the top says **Laptop ✓** once scans are arriving.

If 8080 or 8443 is already used by another program, the server picks the next free port and prints it.

## Notes

- The phone also keeps its own copy, so a Wi-Fi drop loses nothing: unsent scans retry and the badge shows how many are waiting.
- Corner fixes sync both ways. A fix made on the laptop shows up on the phone, and a fix made on the phone re-saves the laptop's JPEG.
- Scans taken from the GitHub address (without the laptop) are kept separately in the phone's browser. Export those from the phone.
- To save somewhere else: `start.bat "D:\My Scans"`.
