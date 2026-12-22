# IndieTerm

A terminal and remote-access program for Windows. (Electron + xterm.js + ssh2)
It saves and connects to SSH, Telnet, serial (COM port), Remote Desktop (RDP), HTTP/HTTPS and FTP/FTPS sessions, and opens CMD and PowerShell as tabs inside the program.
The Korean manual is `README.md`.

## Installation
Run `IndieTerm-Setup-1.4.8.exe` to install. It installs into your user folder (`%LOCALAPPDATA%\Programs\IndieTerm`) without administrator rights and creates desktop and Start menu shortcuts.
From 1.4.5, IndieTerm **always runs as administrator**. The Windows UAC prompt appears every time you start it.
During setup, the "Download and install Npcap" option (selected by default) downloads Npcap from npcap.com and opens Npcap's own installer. Npcap is only needed for packet capture; you can leave it out and install it later from the packet capture screen. It is skipped if Npcap is already installed.
The installer is signed with a self-signed certificate. On PCs without that certificate, if SmartScreen warns you, click **More info → Run anyway**. See "Internal deployment and code signing" below to install the certificate on company PCs.
To uninstall, use the app list in Windows Settings or "Uninstall IndieTerm" in the Start menu. Your saved server list and accounts (`%APPDATA%\IndieTerm`) stay after uninstalling.

## Display language (한국어 / English)
- When setup starts, a window asks you to choose a language (한국어 / English). Setup and IndieTerm use that language.
- After installation, press 한국어, English or Auto in **Settings → 한/영 · Language** to change the display language at once, without restarting. Text already shown in a terminal stays as it is.
- The version is shown next to the name at the top left, at the bottom of the Settings window and in the title of the Help window.
- **Help** (`? Help` at the right of the menu bar, or F1) shows this manual inside the program. When the display language is English you see this English manual; when it is Korean you see the Korean one (`README.md`).
- "Auto" uses the language chosen during setup; without that, it follows the Windows display language (Korean for Korean, English otherwise).
- The translation dictionary is `src/i18n-en.js` (Korean original → English). When you change on-screen text, change the Korean original and the English text together.

## Internal deployment and code signing
- From 1.4.8, IndieTerm.exe and the installer are signed with a free self-signed certificate (name `IndieTerm`, valid until December 2036).
- Because it is self-signed, the publisher is trusted **only on PCs where the certificate is installed**. On those PCs the UAC prompt shows the publisher `IndieTerm` instead of "Unknown publisher". Files downloaded from the internet may still get a SmartScreen warning, so sharing the installer from an internal file share works best.
- **One PC**: get the public certificate `IndieTerm-codesign.cer` and run the line below in an administrator PowerShell. It adds the certificate to Trusted Root Certification Authorities and Trusted Publishers.
```
Import-Certificate -FilePath .\IndieTerm-codesign.cer -CertStoreLocation Cert:\LocalMachine\Root; Import-Certificate -FilePath .\IndieTerm-codesign.cer -CertStoreLocation Cert:\LocalMachine\TrustedPublisher
```
  In an administrator command prompt, `certutil -addstore -f Root IndieTerm-codesign.cer` and `certutil -addstore -f TrustedPublisher IndieTerm-codesign.cer` do the same. `scripts/install-cert.ps1` does it too, and `-Remove` takes it out again.
- **Many PCs (domain)**: in Group Policy Management, edit the GPO to deploy and go to **Computer Configuration → Policies → Windows Settings → Security Settings → Public Key Policies**. Right-click **Trusted Root Certification Authorities** and **Trusted Publishers**, choose Import and add `IndieTerm-codesign.cer` to each. PCs get it at the next policy refresh (`gpupdate /force`).
- To check: right-click the installer → Properties → **Digital Signatures** tab shows `IndieTerm` when the file is signed.
- The private key `IndieTerm-codesign.pfx` is never committed to the repository (`.gitignore`). When you build yourself, put it in the `signing\` folder and `build-windows.bat` signs automatically. On Linux, use `scripts/sign-linux.sh` (osslsigncode). Anyone holding the private key can sign as IndieTerm, so keep it somewhere safe.
- The signature has no timestamp, so after the certificate ends in December 2036 the signature shows as expired. Re-sign with a new certificate before then.

## Automatic updates
- IndieTerm checks the latest release of the GitHub repository `jinhujang/IndieTerm` at startup and every 6 hours. When a new version is available, it asks "Download and install / Later / Skip this version".
- The downloaded installer is installed only after it matches the sha512 value in the release's `latest.yml`. "Install now" closes IndieTerm, installs silently and starts it again; otherwise the update is installed when you close IndieTerm.
- In **Settings → Updates** you can turn off automatic checks or check right away with "Check for updates now".
- The repository must be public to receive updates. If it is private, you see "This repository has no public release yet."
- To publish a new version: raise the version in `package.json`, build the installer, create a GitHub release with the tag `v<version>`, and upload `IndieTerm-Setup-<version>.exe` and `latest.yml`.

## Window and menu bar
- From 1.4.6 there is no standard Windows title bar. The menu bar at the top takes its place.
- The minimize, maximize and close buttons are at the right end of the menu bar.
- Drag an empty part of the menu bar to move the window, and double-click it to maximize or restore. Dragging to a screen edge to snap also works.

## Features
- **Session list**: Group and session tree on the left. Groups (subgroups) come first, then sessions, with ungrouped sessions at the bottom. Session types are SSH, Telnet, Serial, RDP, HTTP, HTTPS, FTP and FTPS. Search, and drag sessions to move them between groups
- **Several sessions at once**: Ctrl+click to select one at a time, Shift+click for a range, Ctrl+A for all visible sessions. Right-click → connect all, move to another group, assign a credential set to all, delete N sessions. Dragging the selected sessions moves them together. Delete key to delete, Esc to clear the selection
- **Nested groups**: Create subgroups inside groups, any number of levels deep (right-click a group → Add subgroup). Drop a group header onto another group to move it inside, or onto empty space to move it to the top level. "Move into another group", move up/down. Deleting a group also deletes all its subgroups and sessions (the number of subgroups and sessions is shown and confirmed first). "Connect to all servers in this group and its subgroups"
- **Import and export**: Write levels in the group column like `HQ/1F/Core` to export and import nested groups as they are. Includes account set names and serial settings (speed, data, parity, stop, flow control). CSV (opens directly in Excel, UTF-8 BOM) or JSON. Passwords are left out by default; choosing "Include saved passwords" warns that they are written as plain text before including them. CSV import reads both UTF-8 and CP949 (saved by Excel) and recognizes English or Korean headers (group, name, type, host, port, user, password…). If a session with the same type, host, port and user already exists in the same group, it is skipped and you are told how many were skipped (both CSV and JSON). RDP columns `rdp_clipboard` (1/0) and `rdp_fullscreen` (1 or empty for full screen, 0 for a window)
- **Credential sets**: Name ID and password (or private key) sets and manage them as a list ("🔑 Credential sets" in the toolbar). Choose a set next to the quick connect box to connect over SSH or Telnet with that account, assign a set when creating or editing a session, right-click a session → "Connect with a credential set…", or right-click a group to assign a set to all sessions in it at once. Passwords are stored encrypted with Windows DPAPI (safeStorage)
- **Serial console**: COM port selection (connected ports are listed automatically, or type one), speed (baud), data bits, parity, stop bits, flow control, Enter key (CR/CR+LF/LF), local echo. Type `COM3` or `COM3:115200` in the quick connect box. Right-click the tab → "Send Break signal". Work logs are saved too
- **Remote Desktop (RDP)**: Uses the built-in Windows Remote Desktop Connection (mstsc). The remote screen appears in a separate Remote Desktop window, by default full screen without a title bar (move the mouse to the top center of the screen to show the connection bar for minimize, window mode and close; Ctrl+Alt+Break switches between window mode and full screen). Under "Display" in the session settings you can choose "Window (with title bar)" and a window size. The IndieTerm tab shows the connection status (closing the tab also closes that window). Clipboard sharing is on by default. A saved password is put into Windows Credentials only while connecting and removed when the window closes. Options for full screen/window, window size, multiple monitors, admin session (/admin), clipboard and drive sharing
- **Web (HTTP/HTTPS)**: Open the web page in a tab inside the program (back, forward, reload, address bar) or in the default browser. Basic authentication logs in automatically with the saved account, option to ignore self-signed certificates, confirmation window on certificate warnings
- **FTP/FTPS**: Once connected, browse, upload, download and drag and drop in the "Files" tab on the left, just like SFTP. Anonymous login, explicit and implicit FTPS
- **Tools tab**: The "Tools" tab next to "Sessions" and "Files" on the left holds port scan, network scan, Ping monitor, packet capture, DHCP server, CMD and PowerShell
- **Ping monitor**: Enter one IP per line, or `192.168.0.10-20`, `10.0.0.0/28` or host names (up to 256). "All in one tab" shows one table; "One tab per IP" opens several tabs side by side. Pings every second, status (reply / unstable / down = no reply 3 times in a row), latest, average, minimum and maximum response time, loss rate, bars for the last 60 pings, status change log, sound alert, CSV export. Also opens from the right-click menu of sessions, groups and tabs
- **Packet capture**: Adapter selection, capture filter (BPF, e.g. `host 192.168.0.1`, `port 22`), all packets (promiscuous mode). Packet list (number, time, source, destination, protocol, length, info), display filter (`arp`, `dhcp`, `icmp`, `dns`, `stp`, `lldp`, `cdp`, `tcp.port==22`, `ip.addr==10.0.0.1`, `and/or/not`, parentheses), packet details (fields by layer) and hex view, save as pcap (opens in Wireshark) and open pcap/pcapng. Decodes Ethernet, VLAN, ARP, IPv4/IPv6, ICMP, TCP, UDP, DNS, DHCP, HTTP, TLS (SNI), SSH, SNMP, Syslog, NTP, TFTP, STP/RSTP, LLDP, CDP, LACP, VRRP, HSRP, OSPF and more. Npcap is required on Windows
- **Follow TCP stream**: Right-click a TCP packet in the capture list → "Follow TCP stream" (or the button in the display filter bar). The data of that one connection is reassembled in order (out-of-order packets sorted, retransmissions skipped, gaps marked), with data sent by the client in red and by the server in blue. View as ASCII, UTF-8, EUC-KR (Korean), hex dump or raw hex, choose a direction (both / one side), find, copy, save as text (.txt) or raw bytes (.bin), and "Show only this stream" filters the packet list. Click the text to jump to that packet
- **Local shell**: Opens CMD, PowerShell (pwsh, WSL) as tabs inside the program from the "Tools" tab on the left. Broadcast input and split view work the same way
- **Administrator rights**: From 1.4.5 IndieTerm always runs as administrator, so all CMD and PowerShell tabs run as administrator too. Because it is always administrator, no separate "Administrator" label is shown
- **Terminal**: SSH, Telnet (automatic login), local shell, multiple tabs, drag tabs to reorder, press `R` to reconnect after a disconnect
- **Split view**: 1 pane / 2 side by side / 2 stacked / 4 panes / tile all
- **Broadcast input**: Turn on "Broadcast input" in the toolbar to send the same keys to every visible terminal. You can also send a one-line command to all of them from the command line at the bottom
- **Paste**: Ctrl+V (setting), Ctrl+Shift+V, Shift+Insert, right mouse click. Multiple lines are sent at once without confirmation, with Enter after each line so they run right away. So that devices don't miss fast input, the delay between lines (default 20 ms, 0 for all at once) can be changed in Settings. Over 500 lines asks once for confirmation
- **Work logs**: Screen output of every SSH and Telnet connection is saved automatically as txt (default `Documents\IndieTerm\logs`; change the folder or turn it off in Settings). Color codes are removed and erased or rewritten text is kept in its final form. Password input that isn't shown on screen is not logged. Screens of full-screen programs such as vi are not logged. Open the log file or folder from the tab's right-click menu
- **Quick connect history**: A successful connection from the quick connect box or scan results is saved as a session in the "Quick connect history" group of the session list (same host, port and user only once, last 100). The password is linked only if you chose to save it in the login window. Can be turned off in Settings
- **DHCP server**: "DHCP server" in the "Tools" tab on the left. While it runs, the button turns green and a green dot appears next to the "Tools" tab name. It is off by default and meant for initial device setup. Choose the adapter, IP range, subnet mask, gateway, DNS, lease time and (optionally) domain, TFTP server (options 66/150) and boot file (option 67), then start it. Choosing an adapter with a default gateway (one that looks like a company network or internet adapter) shows a warning that it could take IPs from other devices. Shows the devices that received an IP (double-click to connect over SSH) and a log. It keeps running when you close its window and stops when the program closes
- **SFTP explorer**: When connected over SSH, the "Files" tab on the left shows the remote folder tree. Drag and drop from Explorer to upload, drag files out to the desktop or elsewhere to download. New folder, rename, delete, cd in the terminal
- **Port scan**: Host and port range (presets of common ports), number of simultaneous connections, banner check, CSV export
- **Network scan**: Enter a CIDR or range or choose your network, ping + TCP check, name lookup, MAC (ARP), CSV export. Connect to found hosts over SSH/Telnet or add them as servers right away

## Shortcuts
| Key | Action |
|---|---|
| F1 | Help |
| Ctrl+Shift+T | Quick connect |
| Ctrl+Shift+M | Broadcast input on/off |
| Ctrl+Tab | Next tab |
| Ctrl+Shift+W | Close tab |
| Ctrl+Shift+C / Ctrl+Insert | Copy |
| Ctrl+Shift+V / Shift+Insert | Paste |
| F12 | Developer tools |

## Building it yourself
Install Node.js 20 or later on Windows, then run `build-windows.bat` in this folder, or run the line below.
```
npm install && npm run dist
```
The result is `dist\IndieTerm-Setup-1.4.8.exe`. If the code is on GitHub, running the `.github/workflows/build-windows.yml` workflow from the Actions tab produces the same installer.
To just run it during development: `npm install`, then `npm start`.

`installer/installer.nsi` is the script used to build the installer with makensis on Linux (it packs electron-builder's win-unpacked folder).

## Good to know
- Npcap license: free Npcap may be used on up to 5 PCs and may not be redistributed inside an installer. So the IndieTerm installer does not contain Npcap; during setup it downloads Npcap from npcap.com (after checking its signature) and opens Npcap's own installer, where you read and accept the license yourself. To install on more than 5 PCs in a company, you need an Npcap OEM internal-use license (paid). https://npcap.com/oem/
- If packet capture says it has no permission, Npcap was installed with the "Administrators only" option. Run IndieTerm as administrator again, or reinstall Npcap without that option.
- The Ping monitor runs Windows ping.exe every second and reads the result.
- To use the DHCP server, the adapter needs a static IP (e.g. 192.168.1.1 / 255.255.255.0). If Windows Firewall asks the first time, allow both private and public networks. It won't start if another program (another DHCP server, Internet Connection Sharing) is using UDP port 67.
- Because IndieTerm runs as administrator, Windows blocks dragging files from a normal Windows Explorer into IndieTerm. To upload to the SFTP file pane, use "Upload files…" or "Upload folder…" in the right-click menu. Dragging from IndieTerm out to Explorer to download still works.
- If you pass UAC from a standard user account with another administrator account's password, that administrator account's session list and settings are used.
- The local shell needs Windows 10 1809 or later (ConPTY).

## Not yet included
- VNC, X11 forwarding, SSH tunneling (port forwarding)
- Statistics graphs for packet capture
- A code signing certificate from a public authority (the current self-signed one is trusted only where it is installed)
