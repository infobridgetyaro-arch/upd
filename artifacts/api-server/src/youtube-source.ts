import { spawn } from "child_process";
import fs from "fs";
import path from "path";

/** In-process cache: YouTube URL → downloaded temp file path */
const ytDownloadCache = new Map<string, string>();

/**
 * Downloads a YouTube (or any yt-dlp-supported) video to a local temp mp4.
 * Uses --merge-output-format mp4 so video+audio are always combined.
 * Results are cached per URL (file is re-used on repeated calls).
 * onProgress receives filtered yt-dlp progress lines (download %, merge).
 */
export async function downloadYouTubeVideoToTemp(
  input: string,
  onProgress?: (msg: string) => void,
): Promise<string> {
  const url = input.trim();

  // Return cached file if it still exists on disk
  const cached = ytDownloadCache.get(url);
  if (cached && fs.existsSync(cached)) {
    onProgress?.("Using cached download — starting playback immediately");
    return cached;
  }

  const uploadsDir = path.join(process.cwd(), "uploads");
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

  const destPath = path.join(uploadsDir, `break_yt_${Date.now()}.mp4`);
  const playerClients = getCookiesConfigured()
    ? "web_creator,android,ios,mweb,web"
    : "web_creator,android,ios,mweb";

  return new Promise((resolve, reject) => {
    const proc = spawn("yt-dlp", [
      "--no-playlist",
      "-f", "b[height<=720]/b[height<=480]/b",
      "--merge-output-format", "mp4",
      "--no-check-certificate",
      "--socket-timeout", "30",
      "--extractor-args", `youtube:player_client=${playerClients};formats=missing_pot`,
      ...getCookiesArgs(),
      "-o", destPath,
      url,
    ]);

    proc.stderr?.on("data", (d: Buffer) => {
      const line = d.toString().trim();
      if (onProgress && line && (
        line.startsWith("[download]") ||
        line.startsWith("[Merger]") ||
        line.startsWith("[ffmpeg]")
      )) {
        onProgress(line.slice(0, 120));
      }
    });

    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      try { fs.unlinkSync(destPath); } catch {}
      reject(new Error("Download timed out after 120 seconds. Try a shorter video or upload the file instead."));
    }, 120000);

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && fs.existsSync(destPath)) {
        ytDownloadCache.set(url, destPath);
        resolve(destPath);
      } else {
        try { fs.unlinkSync(destPath); } catch {}
        reject(new Error(
          `yt-dlp could not download the video (exit ${code}). ` +
          `Is the video public? Try uploading YouTube cookies for restricted videos.`
        ));
      }
    });

    proc.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === "ENOENT") {
        reject(new Error("yt-dlp is not installed. Install with: pip install yt-dlp"));
      } else {
        reject(err);
      }
    });
  });
}

/**
 * Returns yt-dlp --cookies args if a cookies.txt file has been uploaded.
 * The cookies file lives at <cwd>/cookies.txt in Netscape format.
 */
export function getCookiesArgs(): string[] {
  const cookiesPath = path.join(process.cwd(), "cookies.txt");
  return fs.existsSync(cookiesPath) ? ["--cookies", cookiesPath] : [];
}

export function getCookiesConfigured(): boolean {
  return fs.existsSync(path.join(process.cwd(), "cookies.txt"));
}

export async function getYouTubeStreamUrl(input: string): Promise<string> {
  let url = input.trim();
  if (!url.startsWith("http")) {
    if (url.startsWith("@")) {
      url = `https://www.youtube.com/${url}/live`;
    } else if (/^[a-zA-Z0-9_-]{11}$/.test(url)) {
      url = `https://www.youtube.com/watch?v=${url}`;
    } else {
      url = `https://www.youtube.com/@${url}/live`;
    }
  }

  // Player client priority: ios is the most reliable without cookies.
  // mweb is a good fallback. tv_embedded was deprecated in 2025.
  // When cookies.txt is present, web client also works.
  const playerClients = getCookiesConfigured()
    ? "web_creator,android,ios,mweb,web"
    : "web_creator,android,ios,mweb";

  return new Promise((resolve, reject) => {
    const proc = spawn("yt-dlp", [
      "--no-playlist",
      "--no-live-from-start",
      "-f", "b[protocol^=m3u8]/b[ext=mp4]/b",
      "--get-url",
      "--no-check-certificate",
      "--socket-timeout", "15",
      "--extractor-args", `youtube:player_client=${playerClients};formats=missing_pot`,
      "--add-header", "Accept-Language:en-US,en;q=0.9",
      ...getCookiesArgs(),
      url,
    ]);

    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
    proc.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });

    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      reject(new Error("Timeout fetching YouTube URL (30s). Is the channel live/accessible?"));
    }, 30000);

    proc.on("close", (code) => {
      clearTimeout(timer);
      const lines = stdout.trim().split("\n").filter((l) => l.startsWith("http"));
      const streamUrl = lines[0];
      if (code === 0 && streamUrl) {
        resolve(streamUrl);
      } else {
        const errMsg = stderr.trim().slice(0, 500);
        reject(new Error(
          errMsg
            ? `yt-dlp: ${errMsg}`
            : "Could not get YouTube URL. Is the video accessible? Try uploading YouTube cookies."
        ));
      }
    });

    proc.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === "ENOENT") {
        reject(new Error(
          "yt-dlp is not installed.\n" +
          "Install it with:  pip install yt-dlp\n" +
          "Or on Linux:  sudo apt install yt-dlp"
        ));
      } else {
        reject(err);
      }
    });
  });
}
