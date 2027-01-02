# Horizon Webport

> Play Horizon directly in your browser without installing a desktop client.

## Play Online

**[Play Horizon Webport](https://horizon-webport.pages.dev/)**

Open the website, wait for the game and its resources to load, and start playing.

The first visit requires an Internet connection because the browser needs to download the game files. The initial setup may take a while, depending on your connection and device.

## About

Horizon Webport brings the Horizon client to modern web browsers. It uses WebAssembly and WebGPU to run the client in the browser, while browser storage keeps supported player data between visits.

The project is designed to make Horizon accessible without a traditional desktop installation.

## Features

- **Browser-based gameplay:** Launch the client from a supported web browser.
- **WebGPU rendering:** Uses your browser's available graphics adapter.
- **Worlds:** Supports individual and shared worlds.
- **Multiplayer:** Includes the client's multiplayer functionality.
- **Audio:** Browser audio support with playback resumed after user interaction.
- **Persistent saves:** Supported world and player files are saved in browser storage.
- **Resource caching:** The hosted version uses a Service Worker to keep core game files for later visits.
- **Loading feedback:** Displays download progress while files are being retrieved and an activity indicator during game initialization.

Availability of individual features depends on the client, browser, and connection.

## Requirements

- A modern browser with **WebGPU** support.
- A compatible graphics adapter with WebGPU enabled.
- JavaScript enabled.
- Support for WebAssembly and the browser features required by the client.
- An Internet connection for the first load and features that need network access.
- Sufficient device memory and storage for the game files and saved data.

The game cannot start if the browser does not expose WebGPU or cannot provide a usable graphics adapter.

## Browser Compatibility

Horizon Webport targets modern desktop browsers with WebGPU support.

| Browser | Compatibility |
| --- | --- |
| Google Chrome | Supported when WebGPU is available |
| Microsoft Edge | Supported when WebGPU is available |
| Other Chromium-based browsers | Depends on WebGPU and required browser features |
| Mozilla Firefox | Depends on the version and WebGPU availability |
| Mobile browsers | Device and browser dependent |

Browser support alone does not guarantee that a device has a compatible graphics adapter. Performance may vary considerably between devices.

## Offline Mode and Limitations

The hosted version registers `sw.js` to cache the core files needed for later visits. After the first complete online load, some parts of the client can remain available without a connection.

The standalone `single-file.html` launcher is another way to start the client. It retrieves its launcher scripts and game resources from the project repository, so it still needs an Internet connection when those files are not already available locally.

Keep these limitations in mind:

- **First load:** An Internet connection is required to retrieve the game and its resources.
- **Cached files only:** Offline availability is limited to files the browser has already stored. Files that were never downloaded cannot be opened offline.
- **Dynamic resources:** Some resources and network-dependent features may still require an Internet connection.
- **Multiplayer and online services:** Features that communicate with remote services are unavailable without a connection.
- **Browser storage:** Saved data and cached files depend on the browser retaining its site data.
- **Cleared data:** Clearing site data or browser storage can remove cached files and saved data.
- **Updates:** The hosted version receives updates when new files are published. An offline or previously downloaded copy may use older files.

Offline availability is not guaranteed. For the most reliable experience, use the online version.

## Updating

The hosted version is updated when changes are published to the project.

If the game behaves unexpectedly after an update:

1. Reopen the official website while connected to the Internet.
2. Force a reload with `Ctrl + F5`.
3. If the issue continues, clear the website's stored data and load it again.

Clearing site data may also remove locally saved game data. Make sure you understand the consequences before doing so.

## Build from Source

This repository contains the web launcher and the prepared client files used by the webport. It is not a conventional source-only project that can be rebuilt with a single package-manager command.

For local testing, serve the repository through a local web server rather than opening `index.html` directly. The client uses browser features that require a secure context and cross-origin isolation. A deployment must provide the appropriate cross-origin isolation headers, or use the included Service Worker setup where supported.

When deploying, keep the launcher, JavaScript files, WebAssembly module, worker scripts, resource archives, manifests, and their metadata together. The version metadata and chunk manifest must match the files from the same build.

## Troubleshooting

**The page says WebGPU is unavailable:** Use a browser and graphics adapter that support WebGPU, and make sure hardware acceleration is enabled.

**The game gets stuck loading:** Wait for the initial downloads to finish, check your Internet connection, and reload the page. A first load can take longer because the client and resources must be downloaded.

**The browser reports that shared memory is unavailable:** The page needs cross-origin isolation for the client's threaded execution. Use the official hosted version or a deployment configured with the required headers.

**The game does not work offline:** Open the hosted version online first and allow it to finish loading. Only cached files are available offline, and some features always need a connection.

**Saved data is missing:** Check whether the browser cleared site data or is using a different browser profile. Saved data is stored locally by the browser and is not automatically shared between browsers or devices.

**The game is running slowly:** Close other applications and browser tabs, check that hardware acceleration is enabled, and try a browser with working WebGPU support. Performance depends on your device and graphics adapter.

**Changes are not showing up:** Force a reload with `Ctrl + F5`. If necessary, clear the site's stored data and load the latest version again.

## Reporting Bugs

Found a problem? Open an issue in this repository and describe what happened.

When reporting a bug, include:
- Your browser and operating system.
- The device or graphics adapter, if known.
- Whether you are using the hosted version or `single-file.html`.
- The steps needed to reproduce the problem.
- Any relevant error message or screenshot.

## Credits

- **Horizon:** The original project and client.
- **Ale7208:** Webport integration, browser support work, fixes, and maintenance.
- **Web technologies:** WebAssembly, WebGPU, JavaScript, and browser storage APIs.

Horizon and any associated game assets remain the property of their respective owners. This is an independent, unofficial webport and is not affiliated with, endorsed by, or sponsored by Mojang or Microsoft.
