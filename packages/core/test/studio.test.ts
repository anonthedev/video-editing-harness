import { describe, expect, it } from "vitest";
import {
  buildDraftPlaybackPlan,
  computeCompanionAudioSync,
  createInitialEdl,
  isEdlDirtyAgainstVersion,
  mapDraftTimeToSourceMs,
  mapSourceTimeToDraftMs,
  type PlannedSegment,
} from "../src/index.js";

const SAMPLE_SEGMENTS: PlannedSegment[] = [
  {
    index: 0,
    startMs: 500,
    endMs: 2500,
    wordIds: ["w0001", "w0002"],
    reason: "kept",
  },
  {
    index: 1,
    startMs: 4000,
    endMs: 6500,
    wordIds: ["w0005", "w0006"],
    reason: "kept",
  },
];

describe("studio draft EDL playback mapping and dirty checks", () => {
  it("builds a DraftPlaybackPlan and maps draft <-> source timestamps across dropped gaps", () => {
    const plan = buildDraftPlaybackPlan(SAMPLE_SEGMENTS, 8000);

    expect(plan.totalDraftDurationMs).toBe(4500);
    expect(plan.savedMs).toBe(3500);
    expect(plan.savedPercent).toBe(43.8);
    expect(plan.segments).toHaveLength(2);
    expect(plan.segments[0]).toMatchObject({
      sourceStartMs: 500,
      sourceEndMs: 2500,
      draftStartMs: 0,
      draftEndMs: 2000,
      durationMs: 2000,
    });
    expect(plan.segments[1]).toMatchObject({
      sourceStartMs: 4000,
      sourceEndMs: 6500,
      draftStartMs: 2000,
      draftEndMs: 4500,
      durationMs: 2500,
    });

    // Draft -> source mapping
    expect(mapDraftTimeToSourceMs(plan, -100)).toBe(500);
    expect(mapDraftTimeToSourceMs(plan, 0)).toBe(500);
    expect(mapDraftTimeToSourceMs(plan, 1200)).toBe(1700);
    expect(mapDraftTimeToSourceMs(plan, 2000)).toBe(4000);
    expect(mapDraftTimeToSourceMs(plan, 3250)).toBe(5250);
    expect(mapDraftTimeToSourceMs(plan, 9999)).toBe(6500);

    // Leading dropped gap before first segment -> skips to first segment start
    expect(mapSourceTimeToDraftMs(plan, 100)).toEqual({
      draftMs: 0,
      segmentIndex: 0,
      inGap: true,
      skipToSourceMs: 500,
      reachedEnd: false,
    });

    // Inside first segment
    expect(mapSourceTimeToDraftMs(plan, 1500)).toEqual({
      draftMs: 1000,
      segmentIndex: 0,
      inGap: false,
      skipToSourceMs: null,
      reachedEnd: false,
    });

    // Approaching end of first segment with leadMs triggers early skip across interior gap
    expect(mapSourceTimeToDraftMs(plan, 2480, { leadMs: 25 })).toEqual({
      draftMs: 2000,
      segmentIndex: 1,
      inGap: true,
      skipToSourceMs: 4000,
      reachedEnd: false,
    });

    // Inside interior gap -> skips to second segment
    expect(mapSourceTimeToDraftMs(plan, 3100)).toEqual({
      draftMs: 2000,
      segmentIndex: 1,
      inGap: true,
      skipToSourceMs: 4000,
      reachedEnd: false,
    });

    // Inside second segment
    expect(mapSourceTimeToDraftMs(plan, 5000)).toEqual({
      draftMs: 3000,
      segmentIndex: 1,
      inGap: false,
      skipToSourceMs: null,
      reachedEnd: false,
    });

    // Past end of final segment -> reachedEnd
    expect(mapSourceTimeToDraftMs(plan, 6500)).toEqual({
      draftMs: 4500,
      segmentIndex: 1,
      inGap: true,
      skipToSourceMs: null,
      reachedEnd: true,
    });
  });

  it("detects whether working edl.json is dirty relative to the active version", () => {
    const clean = createInitialEdl();
    expect(isEdlDirtyAgainstVersion(undefined, undefined)).toBe(false);
    expect(isEdlDirtyAgainstVersion(clean, undefined)).toBe(false);

    const dropped = {
      ...clean,
      revision: 2,
      droppedWordIds: ["w0002"],
    };
    expect(isEdlDirtyAgainstVersion(dropped, undefined)).toBe(true);
    expect(isEdlDirtyAgainstVersion(dropped, clean)).toBe(true);

    // Same effective EDL with different revision/history is NOT dirty
    const committedCopy = {
      ...dropped,
      revision: 1,
      history: [],
    };
    expect(isEdlDirtyAgainstVersion(dropped, committedCopy)).toBe(false);

    // Render option change marks dirty
    const alteredOptions = {
      ...dropped,
      renderOptions: { ...dropped.renderOptions, normalizeAudio: false },
    };
    expect(isEdlDirtyAgainstVersion(alteredOptions, committedCopy)).toBe(true);
  });

  it("syncs companion base audio for silent HyperFrames compositions without doubling audio when unmuted", () => {
    // Composition already plays its own audio -> never play companion audio
    expect(
      computeCompanionAudioSync({
        compositionHasOwnAudio: true,
        playerPaused: false,
        playerTimeSec: 2.0,
        audioTimeSec: 2.0,
        audioDurationSec: 10,
        audioPaused: false,
      }),
    ).toEqual({ shouldPlay: false, shouldPause: true, seekToSec: null });

    // Silent composition starts playing -> play and align when drifted
    expect(
      computeCompanionAudioSync({
        compositionHasOwnAudio: false,
        playerPaused: false,
        playerTimeSec: 3.5,
        audioTimeSec: 0,
        audioDurationSec: 10,
        audioPaused: true,
      }),
    ).toEqual({ shouldPlay: true, shouldPause: false, seekToSec: 3.5 });

    // Playing within drift threshold -> no stutter seek
    expect(
      computeCompanionAudioSync({
        compositionHasOwnAudio: false,
        playerPaused: false,
        playerTimeSec: 3.55,
        audioTimeSec: 3.5,
        audioDurationSec: 10,
        audioPaused: false,
      }),
    ).toEqual({ shouldPlay: false, shouldPause: false, seekToSec: null });

    // Paused & scrubbed -> pauses and repositions audio
    expect(
      computeCompanionAudioSync({
        compositionHasOwnAudio: false,
        playerPaused: true,
        playerTimeSec: 6.0,
        audioTimeSec: 3.5,
        audioDurationSec: 10,
        audioPaused: false,
      }),
    ).toEqual({ shouldPlay: false, shouldPause: true, seekToSec: 6.0 });

    // Past audio duration -> pauses cleanly
    expect(
      computeCompanionAudioSync({
        compositionHasOwnAudio: false,
        playerPaused: false,
        playerTimeSec: 10.2,
        audioTimeSec: 10.0,
        audioDurationSec: 10.0,
        audioPaused: false,
      }),
    ).toEqual({ shouldPlay: false, shouldPause: true, seekToSec: null });
  });
});
