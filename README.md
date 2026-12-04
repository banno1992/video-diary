# Video Diary

A personal "one second a day" video diary that runs in the browser and installs on an Android phone like an app (a PWA).

- A calendar for the diary's dates. Tap a day to choose its moment.
- Use a 1-second section of a video (with or without its sound) or 1 to 4 photos with a slow zoom.
- Pick media from any day for any day.
- Design the date text: wording, font, size, position, colour.
- Backup and sync through a "Video Diary" folder in Google Drive.
- Export a vertical 1080×1920 MP4 in the browser, or download an After Effects script that builds the same edit as a comp.

No photos, videos or personal details are stored in this repository. They stay on your devices and in your own Google Drive.

## Getting media in

1. **Share from Google Photos (Android).** After installing the app, select photos or videos in Google Photos, tap Share, then tap Video Diary.
2. **Add photos / videos** button: opens the phone's or computer's file picker.
3. **Google Photos picker**: opens Google's picker and downloads what you choose. Google only allows this kind of access through its picker since March 2025.

Items land in the **Inbox**, sorted by the date they were taken (from the photo's EXIF data, the video's metadata or the file name).

## One-time Google setup (for Drive backup and the Google Photos picker)

The app runs without a server, so it needs a free Google "OAuth client ID" that belongs to you.

1. Go to <https://console.cloud.google.com/> and create a project (for example "Video Diary").
2. **APIs & Services › Library**: enable **Google Drive API** and **Photos Picker API**.
3. **Google Auth Platform** (called "OAuth consent screen" in older menus):
   - Branding: app name "Video Diary" and your email as the support email.
   - Audience: choose **External**, leave it in **Testing** and add your own Google account under **Test users**.
4. **Clients › Create client** › type **Web application**. Under **Authorized JavaScript origins** add:
   - `https://banno1992.github.io`
   - `http://localhost:5173` (only needed for local development)
5. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`). Paste it into the app under Settings › Google Drive backup, or put it in `src/config.js`. A client ID is not a secret.

While the app stays in "Testing" mode, Google may ask you to sign in again from time to time. That is normal.

## Development

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # production build in dist/
```

Pushing to `main` deploys to GitHub Pages through `.github/workflows/deploy.yml` (Settings › Pages › Source: GitHub Actions).

### How it fits together

| File | Purpose |
| --- | --- |
| `src/project.js` | The diary data (days, date style, settings) and merging for sync |
| `src/media.js` | Import, capture dates, thumbnails, cutting 1s clips, cleaning photos |
| `src/compose.js` | Drawing shared by previews and export, so what you see is what you get |
| `src/render.js` | MP4 export with WebCodecs ([Mediabunny](https://mediabunny.dev)) |
| `src/ae.js` | After Effects `.jsx` generator |
| `src/google.js`, `src/sync.js` | Google sign-in, Drive backup, Google Photos picker |
| `public/sw.js` | Offline support and the Android Share target |
