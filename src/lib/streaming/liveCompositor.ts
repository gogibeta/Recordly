import {
	getResolutionDimensions,
	type LiveStreamFps,
	type LiveStreamResolution,
} from "@/shared/liveStream";

export interface LiveCompositorOptions {
	screenStream: MediaStream;
	webcamStream?: MediaStream | null;
	microphoneStream?: MediaStream | null;
	resolution: LiveStreamResolution;
	fps: LiveStreamFps;
	styledFrame: boolean;
	micMuted?: boolean;
}

export class LiveStreamCompositor {
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;
	private screenVideo: HTMLVideoElement;
	private webcamVideo: HTMLVideoElement | null = null;
	private audioContext: AudioContext | null = null;
	private micGainNode: GainNode | null = null;
	private outputStream: MediaStream;
	private frameTimer: ReturnType<typeof setInterval> | null = null;
	private destroyed = false;
	private readonly width: number;
	private readonly height: number;
	private readonly fps: LiveStreamFps;
	private readonly styledFrame: boolean;

	constructor(options: LiveCompositorOptions) {
		const dims = getResolutionDimensions(options.resolution);
		this.width = dims.width;
		this.height = dims.height;
		this.fps = options.fps;
		this.styledFrame = options.styledFrame;

		this.canvas = document.createElement("canvas");
		this.canvas.width = this.width;
		this.canvas.height = this.height;
		const ctx = this.canvas.getContext("2d", { alpha: false });
		if (!ctx) {
			throw new Error("Could not initialize 2D live compositor context.");
		}
		this.ctx = ctx;

		this.screenVideo = this.createVideoElement(options.screenStream);
		if (options.webcamStream && options.webcamStream.getVideoTracks().length > 0) {
			this.webcamVideo = this.createVideoElement(options.webcamStream);
		}

		const canvasStream = this.canvas.captureStream(this.fps);
		const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

		const mixedAudioTrack = this.setupAudioMixer(
			options.screenStream,
			options.microphoneStream ?? null,
			Boolean(options.micMuted),
		);
		if (mixedAudioTrack) {
			tracks.push(mixedAudioTrack);
		}

		this.outputStream = new MediaStream(tracks);
		this.startRenderLoop();
	}

	private createVideoElement(stream: MediaStream): HTMLVideoElement {
		const video = document.createElement("video");
		video.srcObject = stream;
		video.muted = true;
		video.playsInline = true;
		video.autoplay = true;
		void video.play().catch(() => {
			/* autoplay may settle once metadata loads */
		});
		return video;
	}

	private setupAudioMixer(
		screenStream: MediaStream,
		microphoneStream: MediaStream | null,
		micMuted: boolean,
	): MediaStreamTrack | null {
		const hasSystemAudio = screenStream.getAudioTracks().length > 0;
		const hasMicAudio = Boolean(microphoneStream && microphoneStream.getAudioTracks().length > 0);
		if (!hasSystemAudio && !hasMicAudio) {
			return null;
		}

		const AudioCtx =
			window.AudioContext ||
			(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtx) {
			return (
				screenStream.getAudioTracks()[0] ??
				microphoneStream?.getAudioTracks()[0] ??
				null
			);
		}

		const audioContext = new AudioCtx({ sampleRate: 48000 });
		this.audioContext = audioContext;
		const destination = audioContext.createMediaStreamDestination();

		if (hasSystemAudio) {
			const systemSource = audioContext.createMediaStreamSource(
				new MediaStream(screenStream.getAudioTracks()),
			);
			const systemGain = audioContext.createGain();
			systemGain.gain.value = 1.0;
			systemSource.connect(systemGain).connect(destination);
		}

		if (hasMicAudio && microphoneStream) {
			const micSource = audioContext.createMediaStreamSource(
				new MediaStream(microphoneStream.getAudioTracks()),
			);
			const micGain = audioContext.createGain();
			micGain.gain.value = micMuted ? 0 : 1.0;
			this.micGainNode = micGain;
			micSource.connect(micGain).connect(destination);
		}

		return destination.stream.getAudioTracks()[0] ?? null;
	}

	setMicMuted(muted: boolean) {
		if (this.micGainNode && this.audioContext) {
			this.micGainNode.gain.setTargetAtTime(
				muted ? 0 : 1.0,
				this.audioContext.currentTime,
				0.015,
			);
		}
	}

	getStream(): MediaStream {
		return this.outputStream;
	}

	private startRenderLoop() {
		const frameIntervalMs = Math.max(8, Math.round(1000 / this.fps));
		this.drawFrame();
		// Interval-driven rendering keeps CFR steady even if the HUD window is backgrounded.
		this.frameTimer = setInterval(() => {
			if (!this.destroyed) {
				this.drawFrame();
			}
		}, frameIntervalMs);
	}

	private drawFrame() {
		const { ctx, width, height } = this;

		if (this.styledFrame) {
			const gradient = ctx.createLinearGradient(0, 0, width, height);
			gradient.addColorStop(0, "#0f172a");
			gradient.addColorStop(0.5, "#1e1b4b");
			gradient.addColorStop(1, "#090d16");
			ctx.fillStyle = gradient;
			ctx.fillRect(0, 0, width, height);
		} else {
			ctx.fillStyle = "#000000";
			ctx.fillRect(0, 0, width, height);
		}

		if (this.screenVideo.readyState >= 2 && this.screenVideo.videoWidth > 0) {
			const padding = this.styledFrame ? Math.round(height * 0.045) : 0;
			const maxW = width - padding * 2;
			const maxH = height - padding * 2;
			const videoAspect = this.screenVideo.videoWidth / this.screenVideo.videoHeight;
			const boxAspect = maxW / maxH;

			let drawW = maxW;
			let drawH = maxH;
			if (videoAspect > boxAspect) {
				drawH = Math.round(maxW / videoAspect);
			} else {
				drawW = Math.round(maxH * videoAspect);
			}
			const drawX = Math.round((width - drawW) / 2);
			const drawY = Math.round((height - drawH) / 2);

			if (this.styledFrame) {
				const radius = Math.round(height * 0.018);
				ctx.save();
				ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
				ctx.shadowBlur = 32;
				ctx.shadowOffsetY = 14;
				this.roundRectPath(ctx, drawX, drawY, drawW, drawH, radius);
				ctx.fillStyle = "#000000";
				ctx.fill();
				ctx.restore();

				ctx.save();
				this.roundRectPath(ctx, drawX, drawY, drawW, drawH, radius);
				ctx.clip();
				ctx.drawImage(this.screenVideo, drawX, drawY, drawW, drawH);
				ctx.restore();
			} else {
				ctx.drawImage(this.screenVideo, drawX, drawY, drawW, drawH);
			}
		}

		if (
			this.webcamVideo &&
			this.webcamVideo.readyState >= 2 &&
			this.webcamVideo.videoWidth > 0
		) {
			const bubbleSize = Math.round(height * 0.22);
			const margin = Math.round(height * 0.04);
			const cx = width - margin - bubbleSize / 2;
			const cy = height - margin - bubbleSize / 2;
			const radius = bubbleSize / 2;

			ctx.save();
			ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
			ctx.shadowBlur = 20;
			ctx.shadowOffsetY = 8;
			ctx.beginPath();
			ctx.arc(cx, cy, radius, 0, Math.PI * 2);
			ctx.fillStyle = "#000000";
			ctx.fill();
			ctx.restore();

			ctx.save();
			ctx.beginPath();
			ctx.arc(cx, cy, radius, 0, Math.PI * 2);
			ctx.clip();

			// Mirror webcam horizontally to match Recordly's webcam bubble preview
			const vw = this.webcamVideo.videoWidth;
			const vh = this.webcamVideo.videoHeight;
			const scale = Math.max(bubbleSize / vw, bubbleSize / vh);
			const sw = vw * scale;
			const sh = vh * scale;
			ctx.translate(cx, cy);
			ctx.scale(-1, 1);
			ctx.drawImage(this.webcamVideo, -sw / 2, -sh / 2, sw, sh);
			ctx.restore();

			ctx.save();
			ctx.beginPath();
			ctx.arc(cx, cy, radius - 1.5, 0, Math.PI * 2);
			ctx.strokeStyle = "rgba(255, 255, 255, 0.32)";
			ctx.lineWidth = 3;
			ctx.stroke();
			ctx.restore();
		}
	}

	private roundRectPath(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		w: number,
		h: number,
		r: number,
	) {
		ctx.beginPath();
		ctx.moveTo(x + r, y);
		ctx.lineTo(x + w - r, y);
		ctx.quadraticCurveTo(x + w, y, x + w, y + r);
		ctx.lineTo(x + w, y + h - r);
		ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
		ctx.lineTo(x + r, y + h);
		ctx.quadraticCurveTo(x, y + h, x, y + h - r);
		ctx.lineTo(x, y + r);
		ctx.quadraticCurveTo(x, y, x + r, y);
		ctx.closePath();
	}

	destroy() {
		this.destroyed = true;
		if (this.frameTimer) {
			clearInterval(this.frameTimer);
			this.frameTimer = null;
		}
		for (const track of this.outputStream.getTracks()) {
			track.stop();
		}
		this.screenVideo.srcObject = null;
		if (this.webcamVideo) {
			this.webcamVideo.srcObject = null;
		}
		if (this.audioContext) {
			void this.audioContext.close().catch(() => {
				/* ignore */
			});
			this.audioContext = null;
		}
		this.micGainNode = null;
	}
}
