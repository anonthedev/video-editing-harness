import { describe, expect, it } from "vitest";
import {
  buildSubtitleCues,
  EXPORT_PLATFORM_PRESETS,
  formatSrtTimestamp,
  formatVttTimestamp,
  generateSrt,
  generateStarterSocialCopy,
  generateVtt,
  type TranscriptDocument,
} from "../src/index.js";

const SAMPLE_TRANSCRIPT: TranscriptDocument = {
  version: 1,
  provider: "deepgram",
  model: "nova-3",
  language: "en",
  durationMs: 4800,
  words: [
    { id: "w0001", index: 0, text: "elo", punctuatedText: "Elo", startMs: 100, endMs: 400, confidence: 0.99, isFiller: false },
    { id: "w0002", index: 1, text: "twin", punctuatedText: "Twin", startMs: 420, endMs: 700, confidence: 0.99, isFiller: false },
    { id: "w0003", index: 2, text: "builds", punctuatedText: "builds", startMs: 730, endMs: 1020, confidence: 0.99, isFiller: false },
    { id: "w0004", index: 3, text: "chess", punctuatedText: "chess", startMs: 1050, endMs: 1380, confidence: 0.99, isFiller: false },
    { id: "w0005", index: 4, text: "ai", punctuatedText: "AI", startMs: 1400, endMs: 1680, confidence: 0.99, isFiller: false },
    { id: "w0006", index: 5, text: "twins", punctuatedText: "twins.", startMs: 1700, endMs: 2150, confidence: 0.99, isFiller: false },
    { id: "w0007", index: 6, text: "try", punctuatedText: "Try", startMs: 2700, endMs: 2950, confidence: 0.99, isFiller: false },
    { id: "w0008", index: 7, text: "it", punctuatedText: "it", startMs: 2960, endMs: 3100, confidence: 0.99, isFiller: false },
    { id: "w0009", index: 8, text: "with", punctuatedText: "with", startMs: 3120, endMs: 3300, confidence: 0.99, isFiller: false },
    { id: "w0010", index: 9, text: "any", punctuatedText: "any", startMs: 3320, endMs: 3560, confidence: 0.99, isFiller: false },
    { id: "w0011", index: 10, text: "username", punctuatedText: "username", startMs: 3590, endMs: 4100, confidence: 0.99, isFiller: false },
    { id: "w0012", index: 11, text: "today", punctuatedText: "today!", startMs: 4120, endMs: 4550, confidence: 0.99, isFiller: false },
  ],
  gaps: [],
};

describe("Export Kit presets, SRT/VTT subtitles, and starter social copy", () => {
  it("formats SRT and VTT timestamps accurately", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(62_345)).toBe("00:01:02,345");
    expect(formatVttTimestamp(3_661_009)).toBe("01:01:01.009");
  });

  it("chunks transcript words into clean non-overlapping SRT and VTT cues", () => {
    const cues = buildSubtitleCues(SAMPLE_TRANSCRIPT);
    expect(cues).toHaveLength(2);
    expect(cues[0]?.text).toBe("Elo Twin builds chess AI twins.");
    expect(cues[1]?.text).toBe("Try it with any username today!");

    const srt = generateSrt(SAMPLE_TRANSCRIPT);
    expect(srt).toContain("1\n00:00:00,100 --> 00:00:02,150\nElo Twin builds chess AI twins.");
    expect(srt).toContain("2\n00:00:02,700 --> 00:00:04,550\nTry it with any username today!");

    const vtt = generateVtt(SAMPLE_TRANSCRIPT);
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).toContain("00:00:00.100 --> 00:00:02.150");
  });

  it("generates platform presets and offline starter post copy", () => {
    expect(EXPORT_PLATFORM_PRESETS.reels_tiktok).toMatchObject({
      width: 1080,
      height: 1920,
      aspect: "9:16",
    });
    expect(EXPORT_PLATFORM_PRESETS.linkedin_4_5).toMatchObject({
      width: 1080,
      height: 1350,
      aspect: "4:5",
    });

    const copy = generateStarterSocialCopy(SAMPLE_TRANSCRIPT, "youtube_shorts");
    expect(copy.title).toBe("Elo Twin builds chess AI twins.");
    expect(copy.hashtags).toContain("#shorts");
    expect(copy.caption).toContain("username today!");
  });
});
