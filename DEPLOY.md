# British First Center — Deployment & Google Login Guide

---

## CURRENT PUBLIC URL (Temporary Tunnel)

The platform is currently accessible at:

**https://whole-tips-bet.loca.lt**

1. Share this link with your students
2. When they first visit, they'll see a "Trust this tunnel?" page — they just click the button to proceed
3. Then they'll see the British First Center login page

> ⚠️ This URL changes if the server restarts. For a permanent URL, use Render below.

---

## STEP 1: Set Up Google Login

To let students sign in with Google, you need credentials from Google Cloud Console:

### 1. Go to Google Cloud Console
- Open https://console.cloud.google.com/apis/credentials
- Sign in with your `britishce44@gmail.com` account (or any Google account)

### 2. Create a Project (if needed)
- Click project dropdown at top → **New Project**
- Name: `British First Center`
- Click **Create**

### 3. Enable the Google+ API
- Go to **APIs & Services** → **Library**
- Search for "Google People API"
- Click **Enable**

### 4. Create OAuth 2.0 Credentials
- Go to **Credentials** tab
- Click **+ Create Credentials** → **OAuth client ID**
- Application type: **Web application**
- Name: `British First Center Web`
- **Authorized JavaScript origins**:
  - `https://whole-tips-bet.loca.lt` (for current tunnel)
  - `https://YOUR-APP.onrender.com` (once deployed to Render)
- **Authorized redirect URIs**:
  - `https://whole-tips-bet.loca.lt/api/auth/google/callback`
  - `https://YOUR-APP.onrender.com/api/auth/google/callback`
- Click **Create**

### 5. Copy Credentials to .env
- Copy **Client ID** and **Client Secret**
- Open `C:\Users\briti\Downloads\BritishCE44_platform\.env`
- Set:
  ```
  GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
  GOOGLE_CLIENT_SECRET=your-client-secret
  ```
- Save the file
- Restart the server (close and re-run `setup.bat`)

### 6. Publish App (Required for non-test users)
- Go to **OAuth consent screen** tab
- Set **User Type** to **External**
- Fill in app name: `British First Center`
- Add your email and `britishce44@gmail.com` as developer contact
- Add these **scopes**: `.../auth/userinfo.email`, `.../auth/userinfo.profile`
- Add test users (your email) for testing
- Click **Save**
- To go live (remove 100-user limit): Click **Publish App**

---

## STEP 2: Permanent Deployment (Render.com — FREE)

Render gives you a permanent HTTPS URL that never changes.

### 1. Create a GitHub account
- Go to https://github.com
- Sign up with `britishce44@gmail.com`
- Verify your email

### 2. Create a new repository
- Click **+** → **New repository**
- Name: `britishfc`
- Repository visibility: **Private** (or Public)
- Click **Create repository**

### 3. Upload the code
After creating the repo, you'll see setup instructions. In the command line:
```bash
cd C:\Users\briti\Downloads\BritishCE44_platform
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/britishfc.git
git push -u origin main
```
> If `git` is not installed, download from https://git-scm.com/download/win

### 4. Deploy on Render
- Go to https://dashboard.render.com
- Sign up with GitHub (free, no credit card)
- Click **New +** → **Web Service**
- Connect your `britishfc` GitHub repository
- Fill in:
  - **Name:** `britishfc`
  - **Runtime:** `Node`
  - **Build Command:** `npm install`
  - **Start Command:** `node server.js`
  - **Plan:** **Free**
- Click **Advanced** → **Add Environment Variable**:
  - `NODE_ENV`: `production`
  - `JWT_SECRET`: (generate a random string)
  - `JWT_EXPIRY`: `24h`
  - `BASE_URL`: `https://britishfc.onrender.com`
  - `GOOGLE_CLIENT_ID`: (paste from Google Console)
  - `GOOGLE_CLIENT_SECRET`: (paste from Google Console)
  - `ADMIN_EMAIL`: `britishce44@gmail.com`
  - `TUNNEL_ENABLED`: `false`
- Click **Deploy**

### 5. Update Google OAuth for Render
- Go back to https://console.cloud.google.com/apis/credentials
- Edit your OAuth client
- Add to **Authorized JavaScript origins**:
  - `https://britishfc.onrender.com`
- Add to **Authorized redirect URIs**:
  - `https://britishfc.onrender.com/api/auth/google/callback`
- Click **Save**

### 6. Done!
Your platform is now live at: **https://britishfc.onrender.com**

---

## Running Locally (Windows)

```bash
cd C:\Users\briti\Downloads\BritishCE44_platform
setup.bat
```

The server will:
1. Start on http://localhost:3000
2. Auto-create a public tunnel URL (if `TUNNEL_ENABLED=true`)
3. Print the tunnel URL in the console

Students can access the tunnel URL from anywhere.

---

## TROUBLESHOOTING

**Students see "localhost is denied"**
→ You sent them a link with `localhost`. Send them: `https://whole-tips-bet.loca.lt?join=ROOMCODE`

**Google Login shows "Error 400: redirect_uri_mismatch"**
→ The redirect URI in Google Cloud Console must exactly match what's in your `.env` file's `BASE_URL` + `/api/auth/google/callback`

**Whiteboard not working**
→ Allow popups for the site in your browser

**No audio/video**
→ Make sure your browser has camera/mic permissions
→ Check that you're using HTTPS (required for WebRTC)

---

## Local Tunnel Auto-Start

The server now auto-creates a public tunnel when `TUNNEL_ENABLED=true` in `.env`.
No need to run localtunnel separately — the server handles it automatically.
