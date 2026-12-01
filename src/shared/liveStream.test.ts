import { describe, expect, it } from "vitest";
import {
	buildRtmpTargetUrl,
	clampAudioBitrateKbps,
	clampVideoBitrateKbps,
	DEFAULT_LIVE_STREAM_CONFIG,
	normalizeLiveStreamConfig,
	parseFfmpegStreamProgress,
	redactStreamKey,
	validateRtmpServerUrl,
} from "./liveStream";

describe("liveStream shared helpers", () => {
	it("normalizes partial or invalid configs safely", () => {
		const normalized = normalizeLiveStreamConfig({
			platform: "twitch",
			serverUrl: "  rtmp://live.twitch.tv/app  ",
			streamKey: "  live_12345  ",
			resolution: "720p",
			fps: 60,
			videoBitrateKbps: 25000,
			audioBitrateKbps: 150,
			encoder: "h264_nvenc",
			styledFrame: false,
		});
		expect(normalized).toEqual({
			platform: "twitch",
			serverUrl: "rtmp://live.twitch.tv/app",
			streamKey: "live_12345",
			resolution: "720p",
			fps: 60,
			videoBitrateKbps: 12000,
			audioBitrateKbps: 160,
			encoder: "h264_nvenc",
			styledFrame: false,
			autoReconnect: true,
		});
		expect(normalizeLiveStreamConfig(null)).toEqual(DEFAULT_LIVE_STREAM_CONFIG);
	});

	it("clamps video and audio bitrates", () => {
		expect(clampVideoBitrateKbps(200)).toBe(1000);
		expect(clampVideoBitrateKbps(50000)).toBe(12000);
		expect(clampVideoBitrateKbps("4500")).toBe(4500);
		expect(clampAudioBitrateKbps(64)).toBe(96);
		expect(clampAudioBitrateKbps(128)).toBe(128);
		expect(clampAudioBitrateKbps(320)).toBe(192);
	});

	it("validates RTMP/RTMPS URLs and builds target URLs cleanly", () => {
		expect(validateRtmpServerUrl("rtmps://a.rtmp.youtube.com/live2")).toBeNull();
		expect(validateRtmpServerUrl("rtmp://live.twitch.tv/app/")).toBeNull();
		expect(validateRtmpServerUrl("https://youtube.com")).not.toBeNull();
		expect(validateRtmpServerUrl("")).not.toBeNull();

		expect(buildRtmpTargetUrl("rtmp://live.twitch.tv/app/", "/sk_abc_123")).toBe(
			"rtmp://live.twitch.tv/app/sk_abc_123",
		);
		expect(() => buildRtmpTargetUrl("rtmp://live.twitch.tv/app", "   ")).toThrow(
			/Stream key is required/,
		);
	});

	it("redacts stream keys from diagnostic text", () => {
		const raw = "Failed connecting to rtmps://a.rtmp.youtube.com/live2/secret-key-999: timeout";
		expect(redactStreamKey(raw, "secret-key-999")).toBe(
			"Failed connecting to rtmps://a.rtmp.youtube.com/live2/••••••••: timeout",
		);
	});

	it("parses FFmpeg live progress telemetry lines", () => {
		const parsed = parseFfmpegStreamProgress(
			"frame=  180 fps= 30.0 q=28.0 size=    3420kB time=00:00:06.00 bitrate=4669.4kbits/s dup=0 drop=2 speed=1.0x",
		);
		expect(parsed).toEqual({
			frame: 180,
			fps: 30,
			bitrateKbps: 4669,
			droppedFrames: 2,
		});
		expect(parseFfmpegStreamProgress("Press [q] to stop, [?] for help")).toBeNull();
	});
});
