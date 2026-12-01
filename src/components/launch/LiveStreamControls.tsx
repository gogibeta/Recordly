import { Button, Spinner, Tooltip } from "@heroui/react";
import { MicrophoneIcon, MicrophoneSlashIcon } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import type { LiveStreamStats } from "@/shared/liveStream";
import styles from "./LaunchWindow.module.css";

interface LiveStreamControlsProps {
	stats: LiveStreamStats;
	micMuted: boolean;
	hasMic: boolean;
	onToggleMicMute: () => void;
	onStopStream: () => void;
	formatTime: (seconds: number) => string;
}

export function LiveStreamControls({
	stats,
	micMuted,
	hasMic,
	onToggleMicMute,
	onStopStream,
	formatTime,
}: LiveStreamControlsProps) {
	const isConnecting = stats.status === "connecting" || stats.status === "reconnecting";
	const isStopping = stats.status === "stopping";
	const hasDrops = stats.droppedFrames > 0 || stats.droppedChunks > 0;

	return (
		<div
			role="group"
			aria-label="Live stream controls"
			className={`${styles.captureControls} sliding-highlight-group`}
		>
			<SlidingHighlight items=".button--ghost" />
			<Tooltip>
				<Button
					isIconOnly
					variant="ghost"
					isDisabled={isStopping}
					className={styles.hudAction}
					aria-label="Stop live stream"
					onPress={onStopStream}
				>
					{isStopping ? (
						<Spinner size="sm" />
					) : (
						<span aria-hidden="true" className="size-4 rounded-[3px] bg-danger" />
					)}
				</Button>
				<Tooltip.Content>Stop live stream</Tooltip.Content>
			</Tooltip>

			<div className={styles.liveStatusGroup}>
				<span
					className={
						isConnecting ? styles.liveBadgeConnecting : styles.liveBadgeActive
					}
				>
					<span aria-hidden="true" className={styles.liveDot} />
					{isConnecting ? "CONNECTING" : "LIVE"}
				</span>
				<span role="timer" aria-live="off" className="text-sm font-semibold tabular-nums">
					{formatTime(stats.elapsedSec).replace(/^0(?=\d:)/, "")}
				</span>
			</div>

			{stats.status === "live" && (
				<div
					className={styles.liveTelemetry}
					title={
						hasDrops
							? `Dropped frames: ${stats.droppedFrames}, dropped chunks: ${stats.droppedChunks}`
							: `Encoder: ${stats.activeEncoder ?? "H.264"}`
					}
				>
					<span
						aria-hidden="true"
						className={hasDrops ? styles.liveHealthWarn : styles.liveHealthGood}
					/>
					<span className="tabular-nums">
						{stats.bitrateKbps > 0 ? `${stats.bitrateKbps} kbps` : "—"}
					</span>
					<span aria-hidden="true" className="opacity-40">
						•
					</span>
					<span className="tabular-nums">{stats.fps > 0 ? `${stats.fps} fps` : "—"}</span>
				</div>
			)}

			{hasMic && (
				<>
					<span aria-hidden="true" className={styles.captureDivider} />
					<Tooltip>
						<Button
							isIconOnly
							variant="ghost"
							isDisabled={isStopping}
							className={styles.hudAction}
							onPress={onToggleMicMute}
							aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
						>
							{micMuted ? (
								<MicrophoneSlashIcon className="size-5 text-danger" />
							) : (
								<MicrophoneIcon weight="fill" className="size-5" />
							)}
						</Button>
						<Tooltip.Content>
							{micMuted ? "Unmute microphone" : "Mute microphone"}
						</Tooltip.Content>
					</Tooltip>
				</>
			)}
		</div>
	);
}
