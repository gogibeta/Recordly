import { describe, expect, it } from "vitest";
import { DEFAULT_LIVE_STREAM_CONFIG } from "../../../src/shared/liveStream";
import {
	buildFfmpegLiveStreamArgs,
	classifyStreamError,
	selectVideoEncoder,
} from "./rtmpStreamer";

describe("rtmpStreamer FFmpeg pipeline helpers", () => {
	it("selects platform-appropriate hardware H.264 encoder when auto", () => {
		expect(
			selectVideoEncoder("auto", new Set(["libx264", "h264_videotoolbox"]), "darwin"),
		).toBe("h264_videotoolbox");
		expect(selectVideoEncoder("auto", new Set(["libx264", "h264_nvenc"]), "win32")).toBe(
			"h264_nvenc",
		);
		expect(selectVideoEncoder("auto", new Set(["libx264"]), "linux")).toBe("libx264");
		expect(selectVideoEncoder("h264_nvenc", new Set(["libx264"]), "win32")).toBe("libx264");
	});

	it("builds broadcast-compliant FLV/RTMP FFmpeg args with 2-second GOP and CBR", () => {
		const args = buildFfmpegLiveStreamArgs(
			{
				...DEFAULT_LIVE_STREAM_CONFIG,
				resolution: "1080p",
				fps: 60,
				videoBitrateKbps: 6000,
				audioBitrateKbps: 160,
			},
			"libx264",
			"rtmp://live.twitch.tv/app/sk_test",
		);

		expect(args).toContain("pipe:0");
		expect(args).toContain("-r");
		expect(args[args.indexOf("-r") + 1]).toBe("60");
		expect(args[args.indexOf("-g") + 1]).toBe("120");
		expect(args[args.indexOf("-b:v") + 1]).toBe("6000k");
		expect(args[args.indexOf("-maxrate") + 1]).toBe("6000k");
		expect(args[args.indexOf("-bufsize") + 1]).toBe("12000k");
		expect(args[args.indexOf("-b:a") + 1]).toBe("160k");
		expect(args[args.indexOf("-f") + 1]).toBe("flv");
		expect(args[args.length - 1]).toBe("rtmp://live.twitch.tv/app/sk_test");
	});

	it("classifies RTMP errors and never leaks stream keys", () => {
		expect(
			classifyStreamError("rtmp://live.twitch.tv/app/my-secret-key: Connection refused", "my-secret-key"),
		).toContain("Could not connect to the RTMP server");

		expect(
			classifyStreamError("NetStream.Publish.BadName for my-secret-key", "my-secret-key"),
		).toContain("Stream key was rejected");

		const generic = classifyStreamError("Unexpected error for my-secret-key", "my-secret-key");
		expect(generic).not.toContain("my-secret-key");
		expect(generic).toContain("••••••••");
	});
});
