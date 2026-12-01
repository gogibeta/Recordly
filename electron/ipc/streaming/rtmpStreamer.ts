import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
	buildRtmpTargetUrl,
	getResolutionDimensions,
	INITIAL_LIVE_STREAM_STATS,
	type LiveStreamConfig,
	type LiveStreamEncoder,
	type LiveStreamStats,
	normalizeLiveStreamConfig,
	parseFfmpegStreamProgress,
	redactStreamKey,
} from "../../../src/shared/liveStream";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { parseAvailableFfmpegEncoders } from "../nativeVideoArgs/encoding";

const execFileAsync = promisify(execFile);

const MAX_QUEUE_CHUNKS = 48;
const MAX_QUEUE_BYTES = 16 * 1024 * 1024; // 16 MiB bounded queue (OBS-style congestion guard)
const STOP_GRACE_MS = 3000;
const STATS_EMIT_INTERVAL_MS = 500;

export type LiveStreamListener = (stats: LiveStreamStats) => void;

const encoderCache = new Map<string, Promise<Set<string>>>();

async function getAvailableEncoders(ffmpegPath: string): Promise<Set<string>> {
	const cached = encoderCache.get(ffmpegPath);
	if (cached) return cached;

	const probe = execFileAsync(ffmpegPath, ["-hide_banner", "-encoders"], {
		timeout: 5000,
		windowsHide: true,
	})
		.then(({ stdout }) => parseAvailableFfmpegEncoders(stdout))
		.catch(() => new Set<string>(["libx264"]));

	encoderCache.set(ffmpegPath, probe);
	return probe;
}

export function selectVideoEncoder(
	requested: LiveStreamEncoder,
	available: Set<string>,
	platform: NodeJS.Platform = process.platform,
): string {
	if (requested !== "auto") {
		if (available.has(requested)) return requested;
		return "libx264";
	}

	const preferredByPlatform: Record<string, string[]> = {
		darwin: ["h264_videotoolbox", "libx264"],
		win32: ["h264_nvenc", "h264_qsv", "h264_amf", "libx264"],
		linux: ["h264_nvenc", "h264_qsv", "libx264"],
	};
	const candidates = preferredByPlatform[platform] ?? ["libx264"];
	for (const candidate of candidates) {
		if (available.has(candidate)) return candidate;
	}
	return "libx264";
}

export function buildFfmpegLiveStreamArgs(
	config: LiveStreamConfig,
	encoder: string,
	targetUrl: string,
): string[] {
	const { width, height } = getResolutionDimensions(config.resolution);
	const gopSize = config.fps * 2; // 2-second keyframe interval required by YouTube/Twitch/Kick
	const maxRate = `${config.videoBitrateKbps}k`;
	const bufSize = `${config.videoBitrateKbps * 2}k`;

	const encoderArgs: string[] = [];
	switch (encoder) {
		case "h264_nvenc":
			encoderArgs.push(
				"-c:v",
				"h264_nvenc",
				"-preset",
				"p4",
				"-tune",
				"ll",
				"-rc",
				"cbr",
				"-bf",
				"0",
			);
			break;
		case "h264_videotoolbox":
			encoderArgs.push(
				"-c:v",
				"h264_videotoolbox",
				"-realtime",
				"1",
				"-allow_sw",
				"1",
				"-profile:v",
				"high",
			);
			break;
		case "h264_qsv":
			encoderArgs.push("-c:v", "h264_qsv", "-preset", "veryfast", "-look_ahead", "0");
			break;
		case "h264_amf":
			encoderArgs.push("-c:v", "h264_amf", "-usage", "ultralowlatency", "-rc", "cbr");
			break;
		default:
			encoderArgs.push(
				"-c:v",
				"libx264",
				"-preset",
				"veryfast",
				"-tune",
				"zerolatency",
				"-profile:v",
				"high",
				"-sc_threshold",
				"0",
			);
			break;
	}

	return [
		"-hide_banner",
		"-loglevel",
		"info",
		"-fflags",
		"+genpts+nobuffer",
		"-flags",
		"low_delay",
		"-i",
		"pipe:0",
		"-vf",
		`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
		"-r",
		String(config.fps),
		...encoderArgs,
		"-b:v",
		maxRate,
		"-maxrate",
		maxRate,
		"-bufsize",
		bufSize,
		"-g",
		String(gopSize),
		"-keyint_min",
		String(gopSize),
		"-pix_fmt",
		"yuv420p",
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		"-c:a",
		"aac",
		"-b:a",
		`${config.audioBitrateKbps}k`,
		"-ar",
		"48000",
		"-ac",
		"2",
		"-f",
		"flv",
		"-flvflags",
		"no_duration_filesize",
		targetUrl,
	];
}

export function classifyStreamError(stderrTail: string, streamKey: string): string {
	const safe = redactStreamKey(stderrTail, streamKey);
	if (/Connection refused|ECONNREFUSED/i.test(safe)) {
		return "Could not connect to the RTMP server. Check the server URL and internet connection.";
	}
	if (/NetStream\.Publish\.BadName|403|Unauthorized|invalid stream/i.test(safe)) {
		return "Stream key was rejected by the server. Verify your stream key and try again.";
	}
	if (/Input\/output error|Broken pipe|Connection reset/i.test(safe)) {
		return "Connection to the RTMP server dropped unexpectedly.";
	}
	if (/No such file or directory|ENOENT/i.test(safe)) {
		return "FFmpeg binary was not found on this system.";
	}
	const lastErrorLine = safe
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("frame="))
		.slice(-1)[0];
	return lastErrorLine || "Live stream exited unexpectedly.";
}

export class RtmpLiveStreamer {
	private process: ChildProcessWithoutNullStreams | null = null;
	private config: LiveStreamConfig | null = null;
	private stats: LiveStreamStats = { ...INITIAL_LIVE_STREAM_STATS };
	private listeners = new Set<LiveStreamListener>();
	private chunkQueue: Buffer[] = [];
	private queuedBytes = 0;
	private waitingForDrain = false;
	private stopping = false;
	private stderrTail: string[] = [];
	private statsTimer: ReturnType<typeof setInterval> | null = null;
	private lastEmitAt = 0;

	subscribe(listener: LiveStreamListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	getStats(): LiveStreamStats {
		const elapsedSec =
			this.stats.startedAtMs &&
			(this.stats.status === "live" || this.stats.status === "reconnecting")
				? Math.max(0, Math.floor((Date.now() - this.stats.startedAtMs) / 1000))
				: this.stats.elapsedSec;
		return {
			...this.stats,
			elapsedSec,
			queuedChunks: this.chunkQueue.length,
		};
	}

	private emit(force = false) {
		const now = Date.now();
		if (!force && now - this.lastEmitAt < STATS_EMIT_INTERVAL_MS) return;
		this.lastEmitAt = now;
		const snapshot = this.getStats();
		for (const listener of this.listeners) {
			try {
				listener(snapshot);
			} catch {
				/* isolate listener failures */
			}
		}
	}

	private startStatsTicker() {
		this.stopStatsTicker();
		this.statsTimer = setInterval(() => {
			if (this.stats.status === "live" || this.stats.status === "connecting") {
				this.emit(true);
			}
		}, 1000);
	}

	private stopStatsTicker() {
		if (this.statsTimer) {
			clearInterval(this.statsTimer);
			this.statsTimer = null;
		}
	}

	async start(rawConfig: Partial<LiveStreamConfig>): Promise<LiveStreamStats> {
		if (this.process) {
			await this.stop();
		}

		const config = normalizeLiveStreamConfig(rawConfig);
		const targetUrl = buildRtmpTargetUrl(config.serverUrl, config.streamKey);
		const ffmpegPath = await getFfmpegBinaryPath();
		const availableEncoders = await getAvailableEncoders(ffmpegPath);
		const activeEncoder = selectVideoEncoder(config.encoder, availableEncoders);

		this.config = config;
		this.stopping = false;
		this.chunkQueue = [];
		this.queuedBytes = 0;
		this.waitingForDrain = false;
		this.stderrTail = [];
		this.stats = {
			...INITIAL_LIVE_STREAM_STATS,
			status: "connecting",
			activeEncoder,
		};
		this.emit(true);

		const args = buildFfmpegLiveStreamArgs(config, activeEncoder, targetUrl);
		const child = spawn(ffmpegPath, args, {
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.process = child;
		this.startStatsTicker();

		child.stdin.on("drain", () => {
			this.waitingForDrain = false;
			this.flushQueue();
		});

		child.stdin.on("error", () => {
			// Handled by process close/error listeners; prevent uncaught EPIPE.
		});

		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			this.handleStderr(chunk);
		});

		child.on("error", (err) => {
			if (this.process !== child) return;
			const message = redactStreamKey(err.message || "Failed to launch FFmpeg.", config.streamKey);
			this.finishProcess(child, "error", message);
		});

		child.on("close", (code, signal) => {
			if (this.process !== child) return;
			if (this.stopping || code === 0 || signal === "SIGTERM") {
				this.finishProcess(child, "idle", null);
				return;
			}
			const reason = classifyStreamError(this.stderrTail.join("\n"), config.streamKey);
			this.finishProcess(child, "error", reason);
		});

		return this.getStats();
	}

	writeChunk(chunk: Uint8Array): { accepted: boolean; dropped: boolean; queuedChunks: number } {
		if (!this.process || this.stopping || this.process.stdin.destroyed) {
			return { accepted: false, dropped: false, queuedChunks: this.chunkQueue.length };
		}

		const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		if (buffer.byteLength === 0) {
			return { accepted: true, dropped: false, queuedChunks: this.chunkQueue.length };
		}

		// Congestion protection: drop incoming chunk if the RTMP socket has stalled
		if (
			this.chunkQueue.length >= MAX_QUEUE_CHUNKS ||
			this.queuedBytes + buffer.byteLength > MAX_QUEUE_BYTES
		) {
			this.stats.droppedChunks += 1;
			this.emit(false);
			return { accepted: false, dropped: true, queuedChunks: this.chunkQueue.length };
		}

		this.chunkQueue.push(buffer);
		this.queuedBytes += buffer.byteLength;
		this.flushQueue();
		return { accepted: true, dropped: false, queuedChunks: this.chunkQueue.length };
	}

	private flushQueue() {
		if (!this.process || this.waitingForDrain || this.stopping) return;
		const stdin = this.process.stdin;
		if (stdin.destroyed || !stdin.writable) return;

		while (this.chunkQueue.length > 0) {
			const next = this.chunkQueue.shift();
			if (!next) break;
			this.queuedBytes = Math.max(0, this.queuedBytes - next.byteLength);
			const ok = stdin.write(next);
			if (!ok) {
				this.waitingForDrain = true;
				break;
			}
		}
	}

	private handleStderr(raw: string) {
		const streamKey = this.config?.streamKey ?? "";
		const lines = raw.split(/[\r\n]+/).filter((line) => line.trim().length > 0);
		for (const line of lines) {
			const redacted = redactStreamKey(line, streamKey);
			this.stderrTail.push(redacted);
			if (this.stderrTail.length > 40) {
				this.stderrTail.shift();
			}

			const progress = parseFfmpegStreamProgress(redacted);
			if (progress) {
				if (progress.fps !== undefined) this.stats.fps = progress.fps;
				if (progress.bitrateKbps !== undefined) this.stats.bitrateKbps = progress.bitrateKbps;
				if (progress.droppedFrames !== undefined) {
					this.stats.droppedFrames = progress.droppedFrames;
				}
				if (
					this.stats.status === "connecting" &&
					((progress.frame ?? 0) > 0 || (progress.bitrateKbps ?? 0) > 0)
				) {
					this.stats.status = "live";
					this.stats.startedAtMs = Date.now();
					this.emit(true);
				} else {
					this.emit(false);
				}
			}
		}
	}

	private finishProcess(
		child: ChildProcessWithoutNullStreams,
		nextStatus: "idle" | "error",
		errorMessage: string | null,
	) {
		if (this.process === child) {
			this.process = null;
		}
		this.stopStatsTicker();
		this.chunkQueue = [];
		this.queuedBytes = 0;
		this.waitingForDrain = false;
		this.stopping = false;

		this.stats = {
			...this.stats,
			status: nextStatus,
			queuedChunks: 0,
			error: errorMessage,
			fps: 0,
			bitrateKbps: 0,
		};
		this.emit(true);
	}

	async stop(): Promise<LiveStreamStats> {
		const child = this.process;
		if (!child) {
			this.stats = { ...INITIAL_LIVE_STREAM_STATS };
			this.emit(true);
			return this.getStats();
		}

		this.stopping = true;
		this.stats = { ...this.stats, status: "stopping" };
		this.emit(true);

		this.chunkQueue = [];
		this.queuedBytes = 0;

		try {
			if (!child.stdin.destroyed) {
				child.stdin.end();
			}
		} catch {
			/* ignore */
		}

		await new Promise<void>((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				clearTimeout(termTimer);
				clearTimeout(killTimer);
				resolve();
			};
			child.once("close", done);
			const termTimer = setTimeout(() => {
				try {
					child.kill("SIGTERM");
				} catch {
					/* ignore */
				}
			}, STOP_GRACE_MS);
			const killTimer = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {
					/* ignore */
				}
				done();
			}, STOP_GRACE_MS + 1500);
		});

		return this.getStats();
	}
}

export const liveStreamer = new RtmpLiveStreamer();

export async function cleanupLiveStream(): Promise<void> {
	await liveStreamer.stop();
}
