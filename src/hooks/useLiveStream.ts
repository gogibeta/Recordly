import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { LiveStreamCompositor } from "@/lib/streaming/liveCompositor";
import {
	DEFAULT_LIVE_STREAM_CONFIG,
	INITIAL_LIVE_STREAM_STATS,
	type LiveStreamConfig,
	type LiveStreamStats,
	normalizeLiveStreamConfig,
	validateRtmpServerUrl,
} from "@/shared/liveStream";

const STREAM_TIMESLICE_MS = 250;

const PREFERRED_LIVE_MIME_TYPES = [
	"video/webm;codecs=h264,opus",
	"video/webm;codecs=vp8,opus",
	"video/webm;codecs=vp9,opus",
	"video/webm",
];

function selectLiveRecorderMimeType(): string | undefined {
	if (typeof MediaRecorder === "undefined") return undefined;
	for (const mime of PREFERRED_LIVE_MIME_TYPES) {
		if (MediaRecorder.isTypeSupported(mime)) return mime;
	}
	return undefined;
}

export interface StartLiveStreamCaptureOptions {
	configOverride?: Partial<LiveStreamConfig>;
	microphoneEnabled: boolean;
	microphoneDeviceId?: string;
	systemAudioEnabled: boolean;
	webcamEnabled: boolean;
	webcamDeviceId?: string;
}

export function useLiveStream() {
	const [config, setConfig] = useState<LiveStreamConfig>(DEFAULT_LIVE_STREAM_CONFIG);
	const [stats, setStats] = useState<LiveStreamStats>(INITIAL_LIVE_STREAM_STATS);
	const [micMuted, setMicMuted] = useState(false);

	const compositorRef = useRef<LiveStreamCompositor | null>(null);
	const recorderRef = useRef<MediaRecorder | null>(null);
	const ownedStreamsRef = useRef<MediaStream[]>([]);
	const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
	const stoppingRef = useRef(false);

	useEffect(() => {
		let cancelled = false;
		const api = window.electronAPI;
		if (!api?.getLiveStreamConfig) return;

		void api.getLiveStreamConfig().then((res) => {
			if (!cancelled && res.success && res.config) {
				setConfig(normalizeLiveStreamConfig(res.config));
			}
		});

		void api.getLiveStreamState?.().then((res) => {
			if (!cancelled && res.success && res.stats) {
				setStats(res.stats);
			}
		});

		const unsubscribe = api.onLiveStreamStats?.((nextStats) => {
			setStats(nextStats);
			if (nextStats.status === "error" && nextStats.error) {
				toast.error(nextStats.error);
			}
		});

		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	}, []);

	const cleanupMedia = useCallback(() => {
		const recorder = recorderRef.current;
		recorderRef.current = null;
		if (recorder && recorder.state !== "inactive") {
			try {
				recorder.stop();
			} catch {
				/* ignore */
			}
		}

		compositorRef.current?.destroy();
		compositorRef.current = null;

		for (const stream of ownedStreamsRef.current) {
			for (const track of stream.getTracks()) {
				track.stop();
			}
		}
		ownedStreamsRef.current = [];
	}, []);

	const stopLiveStream = useCallback(async () => {
		if (stoppingRef.current) return;
		stoppingRef.current = true;
		try {
			cleanupMedia();
			await writeQueueRef.current.catch(() => undefined);
			const res = await window.electronAPI?.stopLiveStream?.();
			if (res?.stats) {
				setStats(res.stats);
			} else {
				setStats(INITIAL_LIVE_STREAM_STATS);
			}
		} finally {
			stoppingRef.current = false;
		}
	}, [cleanupMedia]);

	useEffect(() => {
		return () => {
			cleanupMedia();
		};
	}, [cleanupMedia]);

	const updateConfig = useCallback(async (patch: Partial<LiveStreamConfig>) => {
		setConfig((prev) => {
			const next = normalizeLiveStreamConfig({ ...prev, ...patch });
			void window.electronAPI?.saveLiveStreamConfig?.(next);
			return next;
		});
	}, []);

	const toggleMicMute = useCallback(() => {
		setMicMuted((prev) => {
			const next = !prev;
			compositorRef.current?.setMicMuted(next);
			return next;
		});
	}, []);

	const startLiveStream = useCallback(
		async (options: StartLiveStreamCaptureOptions): Promise<boolean> => {
			const mergedConfig = normalizeLiveStreamConfig({
				...config,
				...options.configOverride,
			});

			const urlError = validateRtmpServerUrl(mergedConfig.serverUrl);
			if (urlError) {
				toast.error(urlError);
				return false;
			}
			if (!mergedConfig.streamKey.trim()) {
				toast.error("Enter a stream key before going live.");
				return false;
			}

			setConfig(mergedConfig);
			setMicMuted(false);

			try {
				const screenStream = await navigator.mediaDevices.getDisplayMedia({
					video: {
						frameRate: { ideal: mergedConfig.fps, max: mergedConfig.fps },
					},
					audio: options.systemAudioEnabled,
				});
				ownedStreamsRef.current.push(screenStream);

				let webcamStream: MediaStream | null = null;
				if (options.webcamEnabled) {
					try {
						webcamStream = await navigator.mediaDevices.getUserMedia({
							video: options.webcamDeviceId
								? { deviceId: { exact: options.webcamDeviceId } }
								: true,
							audio: false,
						});
						ownedStreamsRef.current.push(webcamStream);
					} catch {
						toast.error("Webcam unavailable — streaming screen only.");
					}
				}

				let microphoneStream: MediaStream | null = null;
				if (options.microphoneEnabled) {
					try {
						microphoneStream = await navigator.mediaDevices.getUserMedia({
							audio: options.microphoneDeviceId
								? { deviceId: { exact: options.microphoneDeviceId } }
								: true,
							video: false,
						});
						ownedStreamsRef.current.push(microphoneStream);
					} catch {
						toast.error("Microphone unavailable — streaming without mic audio.");
					}
				}

				const startRes = await window.electronAPI?.startLiveStream?.(mergedConfig);
				if (!startRes?.success) {
					cleanupMedia();
					toast.error(startRes?.error || "Failed to start live stream.");
					return false;
				}
				if (startRes.stats) {
					setStats(startRes.stats);
				}

				const compositor = new LiveStreamCompositor({
					screenStream,
					webcamStream,
					microphoneStream,
					resolution: mergedConfig.resolution,
					fps: mergedConfig.fps,
					styledFrame: mergedConfig.styledFrame,
					micMuted: false,
				});
				compositorRef.current = compositor;

				const videoTrack = screenStream.getVideoTracks()[0];
				if (videoTrack) {
					videoTrack.addEventListener(
						"ended",
						() => {
							void stopLiveStream();
						},
						{ once: true },
					);
				}

				const mimeType = selectLiveRecorderMimeType();
				const recorder = new MediaRecorder(compositor.getStream(), {
					...(mimeType ? { mimeType } : {}),
					videoBitsPerSecond: mergedConfig.videoBitrateKbps * 1000,
					audioBitsPerSecond: mergedConfig.audioBitrateKbps * 1000,
				});
				recorderRef.current = recorder;

				recorder.ondataavailable = (event: BlobEvent) => {
					if (!event.data || event.data.size === 0 || stoppingRef.current) return;
					const blob = event.data;
					writeQueueRef.current = writeQueueRef.current
						.then(async () => {
							if (stoppingRef.current) return;
							const buffer = await blob.arrayBuffer();
							await window.electronAPI?.writeLiveStreamChunk?.(buffer);
						})
						.catch(() => {
							/* ignore write errors after stop */
						});
				};

				recorder.onerror = () => {
					toast.error("Live stream media encoder stopped unexpectedly.");
					void stopLiveStream();
				};

				recorder.start(STREAM_TIMESLICE_MS);
				return true;
			} catch (error) {
				cleanupMedia();
				const message =
					error instanceof Error ? error.message : "Could not start live stream.";
				toast.error(message);
				return false;
			}
		},
		[cleanupMedia, config, stopLiveStream],
	);

	const isStreaming =
		stats.status === "connecting" ||
		stats.status === "live" ||
		stats.status === "reconnecting" ||
		stats.status === "stopping";

	return {
		config,
		stats,
		isStreaming,
		micMuted,
		updateConfig,
		startLiveStream,
		stopLiveStream,
		toggleMicMute,
	};
}
