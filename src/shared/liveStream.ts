export type LiveStreamPlatform = "youtube" | "twitch" | "kick" | "facebook" | "custom";

export type LiveStreamResolution = "720p" | "1080p";

export type LiveStreamFps = 30 | 60;

export type LiveStreamEncoder =
	| "auto"
	| "libx264"
	| "h264_nvenc"
	| "h264_videotoolbox"
	| "h264_qsv"
	| "h264_amf";

export type LiveStreamStatus =
	| "idle"
	| "connecting"
	| "live"
	| "reconnecting"
	| "stopping"
	| "error";

export interface LiveStreamPlatformPreset {
	id: LiveStreamPlatform;
	label: string;
	defaultServerUrl: string;
}

export const LIVE_STREAM_PLATFORMS: readonly LiveStreamPlatformPreset[] = [
	{
		id: "youtube",
		label: "YouTube Live",
		defaultServerUrl: "rtmps://a.rtmp.youtube.com/live2",
	},
	{
		id: "twitch",
		label: "Twitch",
		defaultServerUrl: "rtmp://live.twitch.tv/app",
	},
	{
		id: "kick",
		label: "Kick",
		defaultServerUrl: "rtmps://fa723fc1b171.global-contribute.live-video.net/app",
	},
	{
		id: "facebook",
		label: "Facebook Live",
		defaultServerUrl: "rtmps://live-api-s.facebook.com:443/rtmp",
	},
	{
		id: "custom",
		label: "Custom RTMP",
		defaultServerUrl: "",
	},
] as const;

export interface LiveStreamConfig {
	platform: LiveStreamPlatform;
	serverUrl: string;
	streamKey: string;
	resolution: LiveStreamResolution;
	fps: LiveStreamFps;
	videoBitrateKbps: number;
	audioBitrateKbps: number;
	encoder: LiveStreamEncoder;
	styledFrame: boolean;
	autoReconnect: boolean;
}

export interface LiveStreamStats {
	status: LiveStreamStatus;
	startedAtMs: number | null;
	elapsedSec: number;
	fps: number;
	bitrateKbps: number;
	droppedFrames: number;
	queuedChunks: number;
	droppedChunks: number;
	reconnectAttempts: number;
	activeEncoder: string | null;
	error: string | null;
}

export const DEFAULT_LIVE_STREAM_CONFIG: LiveStreamConfig = {
	platform: "youtube",
	serverUrl: "rtmps://a.rtmp.youtube.com/live2",
	streamKey: "",
	resolution: "1080p",
	fps: 30,
	videoBitrateKbps: 4500,
	audioBitrateKbps: 128,
	encoder: "auto",
	styledFrame: true,
	autoReconnect: true,
};

export const INITIAL_LIVE_STREAM_STATS: LiveStreamStats = {
	status: "idle",
	startedAtMs: null,
	elapsedSec: 0,
	fps: 0,
	bitrateKbps: 0,
	droppedFrames: 0,
	queuedChunks: 0,
	droppedChunks: 0,
	reconnectAttempts: 0,
	activeEncoder: null,
	error: null,
};

const VALID_PLATFORMS = new Set<LiveStreamPlatform>([
	"youtube",
	"twitch",
	"kick",
	"facebook",
	"custom",
]);
const VALID_RESOLUTIONS = new Set<LiveStreamResolution>(["720p", "1080p"]);
const VALID_ENCODERS = new Set<LiveStreamEncoder>([
	"auto",
	"libx264",
	"h264_nvenc",
	"h264_videotoolbox",
	"h264_qsv",
	"h264_amf",
]);

export function getPlatformDefaultServerUrl(platform: LiveStreamPlatform): string {
	return (
		LIVE_STREAM_PLATFORMS.find((preset) => preset.id === platform)?.defaultServerUrl ?? ""
	);
}

export function getResolutionDimensions(resolution: LiveStreamResolution): {
	width: number;
	height: number;
} {
	return resolution === "720p" ? { width: 1280, height: 720 } : { width: 1920, height: 1080 };
}

export function clampVideoBitrateKbps(value: unknown): number {
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return DEFAULT_LIVE_STREAM_CONFIG.videoBitrateKbps;
	return Math.round(Math.min(12000, Math.max(1000, numeric)));
}

export function clampAudioBitrateKbps(value: unknown): number {
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return DEFAULT_LIVE_STREAM_CONFIG.audioBitrateKbps;
	if (numeric <= 96) return 96;
	if (numeric <= 128) return 128;
	if (numeric <= 160) return 160;
	return 192;
}

export function normalizeLiveStreamConfig(raw: unknown): LiveStreamConfig {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ...DEFAULT_LIVE_STREAM_CONFIG };
	}
	const record = raw as Record<string, unknown>;
	const platform: LiveStreamPlatform =
		typeof record.platform === "string" &&
		VALID_PLATFORMS.has(record.platform as LiveStreamPlatform)
			? (record.platform as LiveStreamPlatform)
			: DEFAULT_LIVE_STREAM_CONFIG.platform;

	const rawServerUrl =
		typeof record.serverUrl === "string"
			? record.serverUrl.trim()
			: getPlatformDefaultServerUrl(platform);

	const resolution: LiveStreamResolution =
		typeof record.resolution === "string" &&
		VALID_RESOLUTIONS.has(record.resolution as LiveStreamResolution)
			? (record.resolution as LiveStreamResolution)
			: DEFAULT_LIVE_STREAM_CONFIG.resolution;

	const fps: LiveStreamFps = record.fps === 60 ? 60 : 30;

	const encoder: LiveStreamEncoder =
		typeof record.encoder === "string" &&
		VALID_ENCODERS.has(record.encoder as LiveStreamEncoder)
			? (record.encoder as LiveStreamEncoder)
			: DEFAULT_LIVE_STREAM_CONFIG.encoder;

	return {
		platform,
		serverUrl: rawServerUrl,
		streamKey: typeof record.streamKey === "string" ? record.streamKey.trim() : "",
		resolution,
		fps,
		videoBitrateKbps: clampVideoBitrateKbps(record.videoBitrateKbps),
		audioBitrateKbps: clampAudioBitrateKbps(record.audioBitrateKbps),
		encoder,
		styledFrame:
			typeof record.styledFrame === "boolean"
				? record.styledFrame
				: DEFAULT_LIVE_STREAM_CONFIG.styledFrame,
		autoReconnect:
			typeof record.autoReconnect === "boolean"
				? record.autoReconnect
				: DEFAULT_LIVE_STREAM_CONFIG.autoReconnect,
	};
}

export function validateRtmpServerUrl(serverUrl: string): string | null {
	const trimmed = serverUrl.trim();
	if (!trimmed) return "Stream server URL is required.";
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return "Stream server URL must be a valid rtmp:// or rtmps:// address.";
	}
	if (parsed.protocol !== "rtmp:" && parsed.protocol !== "rtmps:") {
		return "Stream server URL must start with rtmp:// or rtmps://.";
	}
	if (!parsed.hostname) {
		return "Stream server URL is missing a host name.";
	}
	return null;
}

export function buildRtmpTargetUrl(serverUrl: string, streamKey: string): string {
	const error = validateRtmpServerUrl(serverUrl);
	if (error) throw new Error(error);
	const cleanServer = serverUrl.trim().replace(/\/+$/, "");
	const cleanKey = streamKey.trim().replace(/^\/+/, "");
	if (!cleanKey) {
		throw new Error("Stream key is required.");
	}
	return `${cleanServer}/${cleanKey}`;
}

export function redactStreamKey(text: string, streamKey: string): string {
	const cleanKey = streamKey.trim();
	if (!cleanKey) return text;
	return text.split(cleanKey).join("••••••••");
}

export interface ParsedFfmpegProgress {
	fps?: number;
	bitrateKbps?: number;
	droppedFrames?: number;
	frame?: number;
}

export function parseFfmpegStreamProgress(line: string): ParsedFfmpegProgress | null {
	if (!line) return null;
	const result: ParsedFfmpegProgress = {};
	let matched = false;

	const frameMatch = line.match(/\bframe=\s*(\d+)/);
	if (frameMatch) {
		result.frame = Number.parseInt(frameMatch[1], 10);
		matched = true;
	}

	const fpsMatch = line.match(/\bfps=\s*([\d.]+)/);
	if (fpsMatch) {
		const fps = Number.parseFloat(fpsMatch[1]);
		if (Number.isFinite(fps)) {
			result.fps = Math.round(fps * 10) / 10;
			matched = true;
		}
	}

	const bitrateMatch = line.match(/\bbitrate=\s*([\d.]+)\s*kbits\/s/i);
	if (bitrateMatch) {
		const kbps = Number.parseFloat(bitrateMatch[1]);
		if (Number.isFinite(kbps)) {
			result.bitrateKbps = Math.round(kbps);
			matched = true;
		}
	}

	const dropMatch = line.match(/\bdrop=\s*(\d+)/);
	if (dropMatch) {
		result.droppedFrames = Number.parseInt(dropMatch[1], 10);
		matched = true;
	}

	return matched ? result : null;
}
