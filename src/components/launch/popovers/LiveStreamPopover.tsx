import { type ReactElement, useState } from "react";
import { Button } from "@/components/ui/button";
import { EyeIcon, EyeSlashIcon } from "@/components/ui/icons";
import {
	getPlatformDefaultServerUrl,
	LIVE_STREAM_PLATFORMS,
	type LiveStreamConfig,
	type LiveStreamEncoder,
	type LiveStreamFps,
	type LiveStreamPlatform,
	type LiveStreamResolution,
	validateRtmpServerUrl,
} from "@/shared/liveStream";
import styles from "../LaunchWindow.module.css";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import { HudPopover } from "./PopoverScaffold";

const POPOVER_ID = "livestream";
const BITRATE_PRESETS = [2500, 4500, 6000, 8000] as const;
const ENCODER_OPTIONS: Array<{ id: LiveStreamEncoder; label: string }> = [
	{ id: "auto", label: "Auto" },
	{ id: "libx264", label: "x264" },
	{ id: "h264_nvenc", label: "NVENC" },
	{ id: "h264_videotoolbox", label: "VideoToolbox" },
];

export function LiveStreamPopover({
	trigger,
	disabled,
	config,
	onUpdateConfig,
	onGoLive,
}: {
	trigger: ReactElement;
	disabled: boolean;
	config: LiveStreamConfig;
	onUpdateConfig: (patch: Partial<LiveStreamConfig>) => void;
	onGoLive: () => void;
}) {
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const open = isOpen(POPOVER_ID);
	const [showKey, setShowKey] = useState(false);

	const serverError = config.serverUrl ? validateRtmpServerUrl(config.serverUrl) : null;
	const canStart = !disabled && !serverError && config.serverUrl.trim().length > 0 && config.streamKey.trim().length > 0;

	const handlePlatformChange = (platform: LiveStreamPlatform) => {
		const nextUrl =
			platform === "custom" ? config.serverUrl : getPlatformDefaultServerUrl(platform);
		onUpdateConfig({ platform, serverUrl: nextUrl });
	};

	return (
		<HudPopover
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					requestClose(POPOVER_ID);
					return;
				}
				if (!disabled) {
					requestOpen(POPOVER_ID);
				}
			}}
			trigger={trigger}
			align="center"
			label="Live Stream"
			tooltip="Live Stream (RTMP)"
			contentClassName={styles.livePopoverContent}
		>
			<div className={styles.livePopoverBody}>
				<div className={styles.ddLabel}>Live Stream Destination</div>

				<div className={styles.livePillRow} role="radiogroup" aria-label="Streaming platform">
					{LIVE_STREAM_PLATFORMS.map((preset) => (
						<button
							key={preset.id}
							type="button"
							role="radio"
							aria-checked={config.platform === preset.id}
							className={`${styles.livePill} ${
								config.platform === preset.id ? styles.livePillActive : ""
							}`}
							onClick={() => handlePlatformChange(preset.id)}
						>
							{preset.label.replace(" Live", "").replace(" RTMP", "")}
						</button>
					))}
				</div>

				<label className={styles.liveField}>
					<span className={styles.liveFieldLabel}>RTMP Server URL</span>
					<input
						type="text"
						className={styles.liveInput}
						value={config.serverUrl}
						placeholder="rtmps://a.rtmp.youtube.com/live2"
						spellCheck={false}
						onChange={(e) => onUpdateConfig({ serverUrl: e.target.value })}
					/>
					{serverError && <span className={styles.liveFieldError}>{serverError}</span>}
				</label>

				<label className={styles.liveField}>
					<span className={styles.liveFieldLabel}>Stream Key</span>
					<div className={styles.liveKeyRow}>
						<input
							type={showKey ? "text" : "password"}
							className={styles.liveInput}
							value={config.streamKey}
							placeholder="Paste your stream key"
							spellCheck={false}
							autoComplete="off"
							onChange={(e) => onUpdateConfig({ streamKey: e.target.value })}
						/>
						<button
							type="button"
							className={styles.liveKeyToggle}
							aria-label={showKey ? "Hide stream key" : "Show stream key"}
							onClick={() => setShowKey((prev) => !prev)}
						>
							{showKey ? <EyeSlashIcon size={15} /> : <EyeIcon size={15} />}
						</button>
					</div>
				</label>

				<div className={styles.liveGridTwo}>
					<div className={styles.liveField}>
						<span className={styles.liveFieldLabel}>Resolution</span>
						<div className={styles.livePillRow}>
							{(["720p", "1080p"] as LiveStreamResolution[]).map((res) => (
								<button
									key={res}
									type="button"
									className={`${styles.livePill} ${
										config.resolution === res ? styles.livePillActive : ""
									}`}
									onClick={() => onUpdateConfig({ resolution: res })}
								>
									{res}
								</button>
							))}
						</div>
					</div>

					<div className={styles.liveField}>
						<span className={styles.liveFieldLabel}>Frame Rate</span>
						<div className={styles.livePillRow}>
							{([30, 60] as LiveStreamFps[]).map((fps) => (
								<button
									key={fps}
									type="button"
									className={`${styles.livePill} ${
										config.fps === fps ? styles.livePillActive : ""
									}`}
									onClick={() => onUpdateConfig({ fps })}
								>
									{fps} fps
								</button>
							))}
						</div>
					</div>
				</div>

				<div className={styles.liveField}>
					<span className={styles.liveFieldLabel}>Video Bitrate</span>
					<div className={styles.livePillRow}>
						{BITRATE_PRESETS.map((kbps) => (
							<button
								key={kbps}
								type="button"
								className={`${styles.livePill} ${
									config.videoBitrateKbps === kbps ? styles.livePillActive : ""
								}`}
								onClick={() => onUpdateConfig({ videoBitrateKbps: kbps })}
							>
								{(kbps / 1000).toFixed(1).replace(/\.0$/, "")}M
							</button>
						))}
					</div>
				</div>

				<div className={styles.liveField}>
					<span className={styles.liveFieldLabel}>Encoder</span>
					<div className={styles.livePillRow}>
						{ENCODER_OPTIONS.map((enc) => (
							<button
								key={enc.id}
								type="button"
								className={`${styles.livePill} ${
									config.encoder === enc.id ? styles.livePillActive : ""
								}`}
								onClick={() => onUpdateConfig({ encoder: enc.id })}
							>
								{enc.label}
							</button>
						))}
					</div>
				</div>

				<label className={styles.liveToggleRow}>
					<span className={styles.liveFieldLabel}>Recordly styled frame &amp; webcam bubble</span>
					<input
						type="checkbox"
						checked={config.styledFrame}
						onChange={(e) => onUpdateConfig({ styledFrame: e.target.checked })}
					/>
				</label>

				<Button
					type="button"
					variant="destructive"
					className={styles.liveGoButton}
					disabled={!canStart}
					onClick={() => {
						requestClose(POPOVER_ID);
						onGoLive();
					}}
				>
					Go Live
				</Button>
			</div>
		</HudPopover>
	);
}
