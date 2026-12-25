## IndieTerm revision history

### 1.5.2 (2026-12-25)
- **Opening subfolders fixed**: double-clicking a folder in the Files panel didn't open it (the list was redrawn on every click, which broke the second click). Enter also opens a folder, Backspace goes up, and arrow keys select.
- **Uploading from File Explorer**: Windows blocks dragging from File Explorer into the main window because IndieTerm runs as administrator, so there are two new ways in.
  - Copy files or folders in Explorer (Ctrl+C) and press Ctrl+V in the file list to upload them.
  - Open the "drop window" (upload ⤒ button, right-click menu, or the hint under the Files panel) and drag files onto it; they go to the folder open in the Files panel. The window stays on top.
- **Same-name check**: uploading or downloading now asks to overwrite, skip or cancel when a name already exists (before, files were overwritten silently). New folder and rename refuse a name that's already there.
- FTP: double-clicking a link that points to a folder now opens that folder.

### 1.5.1 (2026-12-23)
- **Fewer Claude approvals**: the Claude approval prompt now has "Always allow this tab" (not asked again until that tab is closed) and "Always allow this session" (that session is not asked even after IndieTerm restarts). Always allowed tabs show a 🤖 mark.
- See and remove allowed items in Settings → Claude connection → "Allowed list…". A tab can also be removed with right-click → "Stop always allowing Claude".
- Commands that may be dangerous, such as reboot or delete, are still asked every time, even on an always allowed tab or session.

### 1.5.0 (2026-12-23)
- **Claude connection (MCP)**: when turned on in Settings, the Claude desktop app and Claude Code can list IndieTerm sessions, connect to them, run commands and read the screen output. It uses your Claude subscription; no API key is needed.
  - It opens on this PC only (127.0.0.1), and every connection, command and key press must be allowed in the IndieTerm window (stop keys such as Ctrl+C and Esc excepted). Requests not answered within 2 minutes are rejected.
  - Commands that may be dangerous, such as reboot, delete or format, are marked in red in the approval prompt.
  - Passwords are never given to Claude. Settings → Claude connection → "How to connect…" adds IndieTerm to the Claude desktop app settings or copies the Claude Code command.
- **No more automatic credential sets**: an ID and password typed in the login dialog are no longer saved as a credential set named like `root@192.168.0.1`. They are used for that connection only.
- **CSV import**: a row with an empty credential set name no longer creates a `user@host` credential set; its password is kept, encrypted, on that session only. You can clear it in the session editor.
- **Delete several credential sets at once**: in Credential sets, tick boxes or Ctrl/Shift-click to select several and delete them. Before deleting, IndieTerm shows the count and the sessions that use them.
- **Session list tag colors**: each protocol now has a clearly different color. SSH green, Telnet yellow, RDP blue, Web purple, FTP light blue, Serial orange.
- **Revision history in Help**: Help (F1) has a new "Revision history" tab.

### 1.4.9 (2026-12-22)
- Saved web logins (like Chrome): after you log in on a web tab, IndieTerm offers to save the login and fills it in the next time you open the site.
- Pop-up logins (basic authentication) on switches, NAS boxes and similar devices are saved too.
- Passwords are stored with Windows account encryption (DPAPI). The 🔑 button next to the address bar fills them again; Settings → Web logins turns the feature off or deletes saved logins.
- Removed the self-signed code signing from 1.4.8.

### 1.4.8 (2026-12-22)
- Signed IndieTerm.exe and the installer with a free self-signed certificate for internal deployment. Removed again in 1.4.9.

### 1.4.7 (2026-12-22)
- Removed references to other programs from the Help manual (Korean and English).
- Removed the "Administrator" label (top left, window title, CMD/PowerShell tab names). IndieTerm always runs as administrator.

### 1.4.6 (2026-12-22)
- Removed the Windows title bar from the IndieTerm window; minimize, maximize and close moved to the right end of the menu bar. Drag the menu bar to move the window, double-click it to maximize.
- Added `? Help` (F1) to the menu bar. It shows the Korean or English manual inside the program, depending on the display language.
- Added the English manual.

### 1.4.5 (2026-12-22)
- RDP opens full screen without a title bar by default. "Display" in the session settings chooses window mode and size.
- IndieTerm always runs as administrator (UAC prompt on every start).
- Because of this, Windows blocks dragging files from File Explorer into IndieTerm. Use the upload menu in the SFTP file panel.

### 1.4.4 (2026-12-21)
- RDP opens in a separate Remote Desktop Connection (mstsc) window again. The in-tab display was removed; clipboard sharing is on by default.
- Automatic updates: IndieTerm checks GitHub releases at start and every 6 hours, verifies the downloaded installer and installs it. Settings → Updates turns this off or checks now.

### 1.4.3 (2026-12-21)
- Changed how RDP is shown inside a tab, to fix the remote screen not appearing. Reverted to a separate window in 1.4.4.

### 1.4.2 (2026-12-21)
- The session list shows groups first, then sessions.
- Import skips sessions that already exist (same group, type, address, port and user), so nothing is added twice.
- Select several sessions (Ctrl, Shift, Ctrl+A) to delete them or move them to another group at once.
- Deleting a group also deletes its sessions and subgroups (the count is confirmed first).
- Added RDP display inside an IndieTerm tab (removed in 1.4.4).
- Settings switches between Korean and English immediately, without restarting.
- The version is shown in the window title and the Settings dialog.

### 1.4.1 (2026-12-21)
- Korean or English display, chosen in the program and at setup.
- "Follow TCP stream" in packet capture (ASCII, UTF-8, EUC-KR and hex views, find, save).

### 1.4.0 (2026-12-21)
- Groups can contain subgroups. CSV keeps the hierarchy as `HQ/Floor1/Core`.
- Ping monitor in the Tools tab: watch many IPs or ranges in one window or one window each.
- Packet capture and viewer in the Tools tab (display filters, detail and hex views, pcap save and open). Setup downloads Npcap and opens the Npcap installer.
- Serial (COM port) connections saved as sessions.
- Credential sets: ID and password pairs kept in a list, picked in quick connect and in the session editor.

### 1.3.0 (2026-12-18)
- Added a "Tools" tab next to "Sessions" and "Files" on the left, and moved port scan, network scan, DHCP server, CMD and PowerShell there from the top toolbar.

### 1.2.0 (2026-12-18)
- DHCP server for initial device setup. Off by default; you choose the adapter and IP range when turning it on, with a warning on adapters that look like a company network.
- SSH and Telnet work logs saved automatically as txt. Only what appears on screen is saved, so typed passwords are not recorded.
- Multi-line paste is sent at once without confirmation (line delay in Settings).
- Places reached with quick connect are saved in the "Quick connect history" group.

### 1.1.0 (2026-12-18)
- Save and connect RDP, HTTP/HTTPS and FTP/FTPS sessions.
- CMD and PowerShell open in tabs inside the program, with relaunch as administrator.
- Session CSV export and import. Passwords are left out by default; including them shows a plain-text warning.

### 1.0.0 (2026-12-18)
- First version: group and server list on the left, tabbed terminals on the right, split view, broadcast input to several terminals, multi-line paste.
- SSH and Telnet connections, saved IDs and passwords (encrypted).
- SFTP file explorer on the left for SSH connections, with drag-and-drop transfers.
- Port scan and network scan.
