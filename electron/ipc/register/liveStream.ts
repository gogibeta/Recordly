import { BrowserWindow, ipcMain, safeStorage } from "electron";
import {
	type LiveStreamConfig,
	type LiveStreamStats,
	normalizeLiveStreamConfig,
} from "../../../src/shared/liveStream";
import { readAppSetting, writeAppSetting } from "../../appSettingsStore";
import { liveStreamer } from "../streaming/rtmpStreamer";

const LIVE_STREAM_SETTINGS_KEY = "liveStreamConfig";
const ENCRYPTED_KEY_PREFIX = "enc:v1:";

let unsubscribeStats: (() => void) | null = null;

function encryptStreamKey(plainKey: string): string {
	if (!plainKey) return "";
	try {
		if (safeStorage.isEncryptionAvailable()) {
			return `${ENCRYPTED_KEY_PREFIX}${safeStorage.encryptString(plainKey).toString("base64")}`;
		}
	} catch {
		/* fall back to 0o600 settings store */
	}
	return plainKey;
}

function decryptStreamKey(storedKey: string): string {
	if (!storedKey) return "";
	if (!storedKey.startsWith(ENCRYPTED_KEY_PREFIX)) return storedKey;
	try {
		if (safeStorage.isEncryptionAvailable()) {
			const payload = storedKey.slice(ENCRYPTED_KEY_PREFIX.length);
			return safeStorage.decryptString(Buffer.from(payload, "base64"));
		}
	} catch {
		return "";
	}
	return "";
}

function loadLiveStreamConfig(): LiveStreamConfig {
	const raw = readAppSetting(LIVE_STREAM_SETTINGS_KEY);
	const normalized = normalizeLiveStreamConfig(raw);
	return {
		...normalized,
		streamKey: decryptStreamKey(normalized.streamKey),
	};
}

function saveLiveStreamConfig(partial: Partial<LiveStreamConfig>): LiveStreamConfig {
	const current = loadLiveStreamConfig();
	const next = normalizeLiveStreamConfig({ ...current, ...partial });
	writeAppSetting(LIVE_STREAM_SETTINGS_KEY, {
		...next,
		streamKey: encryptStreamKey(next.streamKey),
	});
	return next;
}

function broadcastLiveStreamStats(stats: LiveStreamStats) {
	for (const win of BrowserWindow.getAllWindows()) {
		if (!win.isDestroyed()) {
			win.webContents.send("live-stream:stats", stats);
		}
	}
}

export function registerLiveStreamHandlers() {
	if (!unsubscribeStats) {
		unsubscribeStats = liveStreamer.subscribe(broadcastLiveStreamStats);
	}

	ipcMain.handle("live-stream:get-config", () => {
		try {
			return { success: true, config: loadLiveStreamConfig() };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	ipcMain.handle("live-stream:save-config", (_event, config: Partial<LiveStreamConfig>) => {
		try {
			const saved = saveLiveStreamConfig(config);
			return { success: true, config: saved };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	ipcMain.handle("live-stream:get-state", () => {
		return { success: true, stats: liveStreamer.getStats() };
	});

	ipcMain.handle("live-stream:start", async (_event, config?: Partial<LiveStreamConfig>) => {
		try {
			const merged = config ? saveLiveStreamConfig(config) : loadLiveStreamConfig();
			const stats = await liveStreamer.start(merged);
			return { success: true, stats };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	ipcMain.handle("live-stream:write-chunk", (_event, chunk: ArrayBuffer | Uint8Array) => {
		const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
		return liveStreamer.writeChunk(bytes);
	});

	ipcMain.handle("live-stream:stop", async () => {
		try {
			const stats = await liveStreamer.stop();
			return { success: true, stats };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});
}
