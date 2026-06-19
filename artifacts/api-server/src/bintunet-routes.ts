import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "http";
import { WebSocketServer } from "ws";
import session from "express-session";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import multer from "multer";
import { storage } from "./storage";
import { insertStreamSchema } from "./schema";
import {
  startStream,
  stopStream,
  restartStream,
  toggleMute,
  addWSClient,
  broadcastGlobal,
  broadcastStream,
  updateStreamOverlays,
  setCameraLink,
  clearCameraLink,
  feedMicAudio,
  updateStreamVolume,
  writeToBrowserCamera,
  browserCameraStreams,
  getStreamLogBuffers,
} from "./stream-manager";
import { getTikTokStreamUrl } from "./tiktok-extractor";
import { startLiveCountPolling, stopLiveCountPolling, getLiveChatId, fetchLiveChat } from "./youtube-counter";
import type { OverlayPosition } from "./overlay-renderer";

interface BroadcastState {
  newsActive: boolean;
  newsText: string;
  newsTitle: string;
  newsBgColor: string;
  newsStyle: string;
  newsAnimation: string;
  newsPosition: OverlayPosition;
  adActive: boolean;
  adText: string;
  adSub: string;
  adStyle: string;
  adPosition: OverlayPosition;
  breakActive: boolean;
  breakText: string;
  breakStyle: string;
  breakVideoUrl: string;
  chatStyle: string;
  statsActive: boolean;
  statsPosition: OverlayPosition;
  subsOverlayActive: boolean;
  subsStyle: string;
  subsPosition: OverlayPosition;
  subsGoal: number;
  // Sub sparkline chart
  subChartActive: boolean;
  subChartData: number[];
  subChartPosition: OverlayPosition;
  mobileSubChartPosition: OverlayPosition;
  // Sub milestone alert
  subAlertActive: boolean;
  subAlertMessage: string;
  chatBurnActive: boolean;
  chatBurnStyle: string;
  chatBurnPosition: OverlayPosition;
  // Super chat
  superChatMessages: Array<{ user: string; amount: string; text: string; color: string; ts: number }>;
  // Guest name tag
  guestNameActive: boolean;
  guestName: string;
  guestTitle: string;
  guestStyle: string;
  guestPosition: OverlayPosition;
  mobileGuestPosition: OverlayPosition;
  // Background gradient
  bgGradientActive: boolean;
  bgGradient1: string;
  bgGradient2: string;
  bgGradientOpacity: number;
  // Mobile (portrait) position overrides
  mobileStatsPosition: OverlayPosition;
  mobileSubsPosition: OverlayPosition;
  mobileChatBurnPosition: OverlayPosition;
  mobileNewsPosition: OverlayPosition;
  mobileAdPosition: OverlayPosition;
  // Element scale (50–200, 100 = actual size)
  statsScale: number;
  subsScale: number;
  chatBurnScale: number;
  newsScale: number;
  adScale: number;
  guestScale: number;
  subChartScale: number;
  globalStreamVolume: number;
  // QR code overlay
  qrActive: boolean;
  qrUrl: string;
  qrSize: number;
}

let broadcastState: BroadcastState = {
  newsActive: false,
  newsText: "Welcome to the live stream! Stay tuned for more updates.",
  newsTitle: "",
  newsBgColor: "#cc0001",
  newsStyle: "Ticker",
  newsAnimation: "Fade",
  newsPosition: { x: 0, y: 95 },
  adActive: false,
  adText: "Big Sale — 50% Off Today Only!",
  adSub: "Use code LIVE at checkout.",
  adStyle: "Banner",
  adPosition: { x: 0, y: 0 },
  breakActive: false,
  breakText: "Be right back — taking a short break!",
  breakStyle: "Countdown",
  breakVideoUrl: "",
  chatStyle: "TV",
  statsActive: true,
  statsPosition: { x: 2, y: 2 },
  subsOverlayActive: false,
  subsStyle: "HUD",
  subsPosition: { x: 72, y: 2 },
  subsGoal: 1000000,
  subChartActive: false,
  subChartData: [],
  subChartPosition: { x: 68, y: 8 },
  mobileSubChartPosition: { x: 5, y: 8 },
  subAlertActive: false,
  subAlertMessage: "",
  chatBurnActive: false,
  chatBurnStyle: "Bubble",
  chatBurnPosition: { x: 2, y: 62 },
  superChatMessages: [],
  guestNameActive: false,
  guestName: "Guest Name",
  guestTitle: "Title / Channel",
  guestStyle: "Classic",
  guestPosition: { x: 2, y: 78 },
  mobileGuestPosition: { x: 2, y: 78 },
  bgGradientActive: false,
  bgGradient1: "#0f0c29",
  bgGradient2: "#302b63",
  bgGradientOpacity: 0.55,
  mobileStatsPosition: { x: 2, y: 2 },
  mobileSubsPosition: { x: 60, y: 2 },
  mobileChatBurnPosition: { x: 2, y: 55 },
  mobileNewsPosition: { x: 0, y: 92 },
  mobileAdPosition: { x: 0, y: 0 },
  statsScale: 100,
  subsScale: 100,
  chatBurnScale: 100,
  newsScale: 100,
  adScale: 100,
  guestScale: 100,
  subChartScale: 100,
  globalStreamVolume: 100,
  qrActive: false,
  qrUrl: "",
  qrSize: 160,
};

const uploadDir = path.join(process.cwd(), "uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const multerStorage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `break-${Date.now()}${ext}`);
  },
});
const upload = multer({
  storage: multerStorage,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = [".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v"];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext));
  },
});

declare module "express-session" {
  interface SessionData {
    authenticated: boolean;
  }
}

const PASSWORD = "bintunet";

let inviteToken: string = crypto.randomBytes(6).toString("hex");

export async function registerBintunetRoutes(
  httpServer: Server,
  app: Express
): Promise<void> {
  const MemoryStore = (await import("memorystore")).default(session);

  app.use(
    session({
      secret: process.env.SESSION_SECRET || "bintunet-secret-key",
      resave: false,
      saveUninitialized: false,
      store: new MemoryStore({ checkPeriod: 86400000 }),
      cookie: {
        maxAge: 24 * 60 * 60 * 1000,
        httpOnly: true,
        secure: false,
        sameSite: "lax",
      },
    })
  );

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    if (!req.session?.authenticated) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    next();
  }

  function buildInviteUrl(req: Request): string {
    const proto =
      (req.get("x-forwarded-proto") as string | undefined)?.split(",")[0].trim() ||
      req.protocol;
    const host = req.get("x-forwarded-host") || req.get("host");
    return `${proto}://${host}/join?token=${inviteToken}`;
  }

  app.post("/api/auth/login", (req: Request, res: Response): void => {
    const { password } = req.body;
    if (password === PASSWORD) {
      req.session.authenticated = true;
      res.json({ success: true });
      return;
    }
    res.status(401).json({ message: "Invalid password" });
  });

  app.get("/api/auth/check", (req: Request, res: Response): void => {
    if (req.session?.authenticated) {
      res.json({ authenticated: true });
      return;
    }
    res.status(401).json({ authenticated: false });
  });

  app.post("/api/auth/logout", (req: Request, res: Response): void => {
    req.session.destroy(() => {
      res.json({ success: true });
    });
  });

  app.get("/api/invite", requireAuth, (req: Request, res: Response): void => {
    res.json({ token: inviteToken, url: buildInviteUrl(req) });
  });

  app.post(
    "/api/invite/regenerate",
    requireAuth,
    (req: Request, res: Response): void => {
      inviteToken = crypto.randomBytes(6).toString("hex");
      res.json({ token: inviteToken, url: buildInviteUrl(req) });
    }
  );

  app.post("/api/invite/claim", (req: Request, res: Response): void => {
    const { token } = req.body;
    if (!token || token !== inviteToken) {
      res.status(401).json({ message: "Invalid or expired invite link." });
      return;
    }
    req.session.authenticated = true;
    res.json({ success: true });
  });

  app.get("/api/streams", requireAuth, (_req: Request, res: Response): void => {
    res.json(storage.getStreams());
  });

  app.post("/api/streams", requireAuth, (req: Request, res: Response): void => {
    try {
      const data = insertStreamSchema.parse(req.body);
      const stream = storage.createStream(data);
      res.json(stream);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.patch(
    "/api/streams/:id",
    requireAuth,
    (req: Request, res: Response): void => {
      const stream = storage.updateStream(String(req.params.id), req.body);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      res.json(stream);
    }
  );

  app.delete(
    "/api/streams/:id",
    requireAuth,
    (req: Request, res: Response): void => {
      const id = String(req.params.id);
      // stopStream removes from activeStreams; safe to call even if not running.
      try { stopStream(id); } catch {}
      const deleted = storage.deleteStream(id);
      if (!deleted) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      // Notify all frontends to remove the card and purge local data.
      broadcastStream(id, "deleted", {});
      res.json({ success: true });
    }
  );

  app.post(
    "/api/streams/:id/start",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      try {
        await startStream(String(req.params.id));
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.post(
    "/api/streams/:id/stop",
    requireAuth,
    (req: Request, res: Response): void => {
      try {
        const id = String(req.params.id);
        // stopStream now deletes from activeStreams immediately, so handleProcessExit
        // won't fire and won't double-broadcast "deleted" when FFmpeg finally exits.
        stopStream(id);
        storage.deleteStream(id);
        // Notify all connected frontends to clean up stream state right away
        // (logs, stats, chat) — don't wait for FFmpeg to fully exit.
        broadcastStream(id, "deleted", {});
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.post(
    "/api/streams/:id/restart",
    requireAuth,
    (req: Request, res: Response): void => {
      try {
        restartStream(String(req.params.id));
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.post(
    "/api/streams/:id/mute",
    requireAuth,
    (req: Request, res: Response): void => {
      try {
        const { muted } = req.body;
        toggleMute(String(req.params.id), muted);
        res.json({ success: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.get(
    "/api/streams/:id/preview",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const stream = storage.getStream(String(req.params.id));
        if (!stream) {
          res.status(404).json({ message: "Stream not found" });
          return;
        }
        if (!stream.tiktokUsername) {
          res.status(400).json({ message: "No TikTok username set" });
          return;
        }
        const url = await getTikTokStreamUrl(stream.tiktokUsername, stream.quality || "best");
        const isHls = url.includes(".m3u8");
        res.json({
          isLive: true,
          hlsUrl: isHls ? url : null,
          flvUrl: isHls ? null : url,
          title: null,
          roomId: "streamlink",
        });
      } catch (e: any) {
        res.status(400).json({ message: e.message, isLive: false });
      }
    }
  );

  app.get(
    "/api/preview/:username",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const url = await getTikTokStreamUrl(String(req.params.username), "best");
        const isHls = url.includes(".m3u8");
        res.json({
          isLive: true,
          hlsUrl: isHls ? url : null,
          flvUrl: isHls ? null : url,
          title: null,
          roomId: "streamlink",
        });
      } catch (e: any) {
        res.status(400).json({ message: e.message, isLive: false });
      }
    }
  );

  const cameraTokens = new Map<string, { streamId: string; expires: number }>();

  app.get(
    "/api/streams/:id/camera-token",
    requireAuth,
    (req: Request, res: Response): void => {
      const streamId = String(req.params.id);
      const stream = storage.getStream(streamId);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      const token = crypto.randomBytes(12).toString("hex");
      cameraTokens.set(token, { streamId, expires: Date.now() + 7 * 24 * 60 * 60 * 1000 });
      const proto =
        (req.get("x-forwarded-proto") as string | undefined)?.split(",")[0].trim() ||
        req.protocol;
      const host = req.get("x-forwarded-host") || req.get("host");
      const url = `${proto}://${host}/camera/${token}`;
      setCameraLink(streamId, url);
      res.json({ token, url });
    }
  );

  app.get(
    "/api/camera/:token",
    async (req: Request, res: Response): Promise<void> => {
      const entry = cameraTokens.get(String(req.params.token));
      if (!entry || Date.now() > entry.expires) {
        res.status(404).json({ message: "Invalid or expired camera link" });
        return;
      }
      const stream = storage.getStream(entry.streamId);
      if (!stream) {
        res.status(404).json({ message: "Stream not found" });
        return;
      }
      res.json({
        streamId: entry.streamId,
        youtubeChannelId: stream.youtubeChannelId,
        status: stream.status,
        sourceType: stream.sourceType,
      });
    }
  );

  app.get(
    "/api/streams/:id/chat",
    requireAuth,
    async (req: Request, res: Response): Promise<void> => {
      const streamId = String(req.params.id);
      const chatId = getLiveChatId(streamId);
      if (!chatId) {
        res.json({ messages: [], hasChat: false });
        return;
      }
      try {
        const messages = await fetchLiveChat(streamId, chatId);
        res.json({ messages, hasChat: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  app.get(
    "/api/camera/:token/chat",
    async (req: Request, res: Response): Promise<void> => {
      const entry = cameraTokens.get(String(req.params.token));
      if (!entry || Date.now() > entry.expires) {
        res.status(404).json({ message: "Invalid or expired camera link" });
        return;
      }
      const chatId = getLiveChatId(entry.streamId);
      if (!chatId) {
        res.json({ messages: [], hasChat: false });
        return;
      }
      try {
        const messages = await fetchLiveChat(entry.streamId, chatId);
        res.json({ messages, hasChat: true });
      } catch (e: any) {
        res.status(400).json({ message: e.message });
      }
    }
  );

  // ── Broadcast state ──────────────────────────────────────────────────────
  app.get("/api/broadcast", (_req: Request, res: Response): void => {
    res.json(broadcastState);
  });

  app.post("/api/broadcast", requireAuth, (req: Request, res: Response): void => {
    broadcastState = { ...broadcastState, ...req.body };
    broadcastGlobal("broadcast", broadcastState);

    // Propagate stream volume immediately (triggers fast FFmpeg restart on all active streams)
    if (req.body.globalStreamVolume !== undefined) {
      updateStreamVolume(broadcastState.globalStreamVolume);
    }

    updateStreamOverlays({
      newsActive:             broadcastState.newsActive,
      newsText:               broadcastState.newsText,
      newsTitle:              broadcastState.newsTitle,
      newsBgColor:            broadcastState.newsBgColor,
      newsStyle:              broadcastState.newsStyle,
      newsAnimation:          broadcastState.newsAnimation,
      newsPosition:           broadcastState.newsPosition,
      adActive:               broadcastState.adActive,
      adText:                 broadcastState.adText,
      adSub:                  broadcastState.adSub,
      adStyle:                broadcastState.adStyle,
      adPosition:             broadcastState.adPosition,
      breakActive:            broadcastState.breakActive,
      breakText:              broadcastState.breakText,
      breakStyle:             broadcastState.breakStyle,
      breakVideoUrl:          broadcastState.breakVideoUrl,
      statsActive:            broadcastState.statsActive,
      statsPosition:          broadcastState.statsPosition,
      subsOverlayActive:      broadcastState.subsOverlayActive,
      subsStyle:              broadcastState.subsStyle,
      subsPosition:           broadcastState.subsPosition,
      subsGoal:               broadcastState.subsGoal,
      subChartActive:         broadcastState.subChartActive,
      subChartData:           broadcastState.subChartData,
      subChartPosition:       broadcastState.subChartPosition,
      mobileSubChartPosition: broadcastState.mobileSubChartPosition,
      subAlertActive:         broadcastState.subAlertActive,
      subAlertMessage:        broadcastState.subAlertMessage,
      chatBurnActive:         broadcastState.chatBurnActive,
      chatBurnStyle:          broadcastState.chatBurnStyle,
      chatBurnPosition:       broadcastState.chatBurnPosition,
      superChatMessages:      broadcastState.superChatMessages,
      guestNameActive:        broadcastState.guestNameActive,
      guestName:              broadcastState.guestName,
      guestTitle:             broadcastState.guestTitle,
      guestStyle:             broadcastState.guestStyle,
      guestPosition:          broadcastState.guestPosition,
      mobileGuestPosition:    broadcastState.mobileGuestPosition,
      bgGradientActive:       broadcastState.bgGradientActive,
      bgGradient1:            broadcastState.bgGradient1,
      bgGradient2:            broadcastState.bgGradient2,
      bgGradientOpacity:      broadcastState.bgGradientOpacity,
      mobileStatsPosition:    broadcastState.mobileStatsPosition,
      mobileSubsPosition:     broadcastState.mobileSubsPosition,
      mobileChatBurnPosition: broadcastState.mobileChatBurnPosition,
      mobileNewsPosition:     broadcastState.mobileNewsPosition,
      mobileAdPosition:       broadcastState.mobileAdPosition,
      statsScale:             broadcastState.statsScale,
      subsScale:              broadcastState.subsScale,
      chatBurnScale:          broadcastState.chatBurnScale,
      newsScale:              broadcastState.newsScale,
      adScale:                broadcastState.adScale,
      guestScale:             broadcastState.guestScale,
      subChartScale:          broadcastState.subChartScale,
      qrActive:               broadcastState.qrActive,
      qrUrl:                  broadcastState.qrUrl,
      qrSize:                 broadcastState.qrSize,
      qrPosition:             { x: 88, y: 10 },
    });
    res.json(broadcastState);
  });

  // ── Break video upload ────────────────────────────────────────────────────
  app.post(
    "/api/upload/break-video",
    requireAuth,
    upload.single("video"),
    (req: Request, res: Response): void => {
      if (!req.file) {
        res.status(400).json({ message: "No video file provided or unsupported format." });
        return;
      }
      const fileUrl = `/api/uploads/${req.file.filename}`;
      res.json({ url: fileUrl, filename: req.file.filename, size: req.file.size });
    }
  );

  app.get("/api/uploads/:filename", (req: Request, res: Response): void => {
    const filename = path.basename(String(req.params.filename));
    const filePath = path.join(uploadDir, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ message: "File not found" });
      return;
    }
    res.sendFile(filePath);
  });

  // Use noServer:true for all WebSocket servers and route upgrades manually.
  // If multiple WebSocketServer instances share the same httpServer via the
  // `server` option, the ws library calls abortHandshake() when a path
  // doesn't match — destroying the socket before the correct server handles it.
  const wss    = new WebSocketServer({ noServer: true });
  const micWss = new WebSocketServer({ noServer: true });
  const camWss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = req.url ?? "";
    const pathname = url.split("?")[0];
    const route = (target: typeof wss) => {
      target.handleUpgrade(req, socket, head, (ws) => target.emit("connection", ws, req));
    };
    if (pathname === "/ws")      return route(wss);
    if (pathname === "/ws-mic")  return route(micWss);
    if (pathname === "/ws-cam")  return route(camWss);
    socket.destroy();
  });

  wss.on("connection", (ws) => {
    addWSClient(ws);
    if (ws.readyState === ws.OPEN) {
      // Send current broadcast state so stage page syncs instantly
      ws.send(JSON.stringify({ type: "broadcast", streamId: null, data: broadcastState }));
      // Replay buffered logs for all active streams so a page-refresh doesn't lose history
      for (const [streamId, lines] of getStreamLogBuffers()) {
        for (const data of lines) {
          ws.send(JSON.stringify({ type: "log", streamId, data }));
        }
      }
    }
  });

  // ── /ws-mic — browser microphone → FFmpeg pipe:5 (PCM16 mono 44100 Hz) ──
  micWss.on("connection", (ws) => {
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        feedMicAudio(data as Buffer);
      }
    });
  });

  // ── /ws-cam — browser camera WebM → FFmpeg stdin (pipe:0) ─────────────
  camWss.on("connection", (ws) => {
    let camStreamId: string | null = null;
    let authenticated = false;

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        // Binary frames = WebM video chunks from MediaRecorder
        if (authenticated && camStreamId) {
          writeToBrowserCamera(camStreamId, data as Buffer);
        }
        return;
      }
      try {
        const msg = JSON.parse(data.toString());

        if (msg.type === "cam_auth") {
          const entry = cameraTokens.get(String(msg.token));
          if (!entry || Date.now() > entry.expires) {
            ws.send(JSON.stringify({ type: "cam_auth_fail", message: "Invalid or expired camera link" }));
            return;
          }
          authenticated = true;
          camStreamId = entry.streamId;
          const stream = storage.getStream(entry.streamId);
          ws.send(JSON.stringify({
            type: "cam_auth_ok",
            streamId: entry.streamId,
            streamStatus: stream?.status || "idle",
          }));
          return;
        }

        if (!authenticated || !camStreamId) return;

        if (msg.type === "cam_start") {
          browserCameraStreams.add(camStreamId);
          const stream = storage.getStream(camStreamId);
          if (stream) {
            // Always (re)start so the stream uses the browser camera as its source.
            // startStream() calls stopStream() first, handling any already-running state.
            startStream(camStreamId).catch((e: any) => {
              ws.send(JSON.stringify({ type: "cam_error", message: e.message }));
            });
          }
        }

        if (msg.type === "cam_stop") {
          browserCameraStreams.delete(camStreamId);
          stopStream(camStreamId);
          ws.send(JSON.stringify({ type: "cam_stopped" }));
        }
      } catch {}
    });

    ws.on("close", () => {
      if (camStreamId) {
        browserCameraStreams.delete(camStreamId);
        stopStream(camStreamId);
      }
    });
  });

  startLiveCountPolling();
  httpServer.on("close", stopLiveCountPolling);
}
