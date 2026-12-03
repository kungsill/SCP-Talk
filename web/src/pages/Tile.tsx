import {
  AudioTrack,
  ConnectionQualityIndicator,
  FocusToggle,
  ParticipantName,
  ParticipantPlaceholder,
  ParticipantTile,
  ScreenShareIcon,
  TrackMutedIndicator,
  VideoTrack,
  isTrackReference,
  useEnsureTrackRef,
  type TrackReferenceOrPlaceholder,
} from '@livekit/components-react';
import { Track } from 'livekit-client';
import { TileFx } from './MeetFx';


/** LiveKit's ParticipantTile with Thai labels ("จอที่แชร์" instead of "'s screen"). */
export function Tile({ trackRef }: { trackRef?: TrackReferenceOrPlaceholder }) {
  return (
    <ParticipantTile trackRef={trackRef}>
      <TileBody />
    </ParticipantTile>
  );
}

function TileBody() {
  const trackRef = useEnsureTrackRef();
  const isScreen = trackRef.source === Track.Source.ScreenShare;
  const hasVideo = isTrackReference(trackRef) && (trackRef.source === Track.Source.Camera || isScreen);
  return (
    <>
      {hasVideo ? <VideoTrack trackRef={trackRef} /> : isTrackReference(trackRef) && <AudioTrack trackRef={trackRef} />}
      <div className="lk-participant-placeholder">
        <ParticipantPlaceholder />
      </div>
      <div className="lk-participant-metadata">
        <div className="lk-participant-metadata-item">
          {isScreen ? (
            <>
              <ScreenShareIcon style={{ marginRight: '0.25rem' }} />
              <ParticipantName>&nbsp;— จอที่แชร์</ParticipantName>
            </>
          ) : (
            <>
              <TrackMutedIndicator trackRef={{ participant: trackRef.participant, source: Track.Source.Microphone }} show="muted" />
              <ParticipantName />
            </>
          )}
        </div>
        <ConnectionQualityIndicator className="lk-participant-metadata-item" />
      </div>
      {!isScreen && <TileFx identity={trackRef.participant.identity} />}
      <FocusToggle trackRef={trackRef} title="ขยาย/ย่อ" />
    </>
  );
}
