import type {
  ExportPlatformPreset,
  TranscriptDocument,
  WordToken,
} from "./schema.js";

export interface ExportPlatformPresetSpec {
  id: ExportPlatformPreset;
  label: string;
  aspect: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  description: string;
}

export const EXPORT_PLATFORM_PRESETS: Record<
  ExportPlatformPreset,
  ExportPlatformPresetSpec
> = {
  source: {
    id: "source",
    label: "Original",
    aspect: "source",
    width: null,
    height: null,
    fps: null,
    description: "Keep active version resolution and aspect ratio.",
  },
  reels_tiktok: {
    id: "reels_tiktok",
    label: "Reels / TikTok",
    aspect: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    description: "Vertical 1080×1920 H.264 + AAC 192k (-14 LUFS ready).",
  },
  youtube_shorts: {
    id: "youtube_shorts",
    label: "YouTube Shorts",
    aspect: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    description: "Vertical 1080×1920 optimized for YouTube Shorts.",
  },
  youtube_16_9: {
    id: "youtube_16_9",
    label: "YouTube 16:9",
    aspect: "16:9",
    width: 1920,
    height: 1080,
    fps: 30,
    description: "Widescreen 1920×1080 landscape export.",
  },
  linkedin_4_5: {
    id: "linkedin_4_5",
    label: "LinkedIn / IG 4:5",
    aspect: "4:5",
    width: 1080,
    height: 1350,
    fps: 30,
    description: "Portrait 1080×1350 feed format for LinkedIn & Instagram.",
  },
  square_1_1: {
    id: "square_1_1",
    label: "Square 1:1",
    aspect: "1:1",
    width: 1080,
    height: 1080,
    fps: 30,
    description: "Square 1080×1080 social feed format.",
  },
};

export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  wordIds: string[];
}

export interface SubtitleBuildOptions {
  maxWordsPerCue?: number;
  maxCharsPerCue?: number;
  maxCueDurationMs?: number;
  pauseBreakMs?: number;
}

export function formatSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return (
    `${String(hours).padStart(2, "0")}:` +
    `${String(mins).padStart(2, "0")}:` +
    `${String(secs).padStart(2, "0")},` +
    `${String(millis).padStart(3, "0")}`
  );
}

export function formatVttTimestamp(ms: number): string {
  return formatSrtTimestamp(ms).replace(",", ".");
}

function endsSentence(token: WordToken): boolean {
  return /[.?!…]["'”’)]*$/.test(token.punctuatedText.trim());
}

/**
 * Groups word-level transcript tokens into readable subtitle cues respecting
 * sentence punctuation, natural pauses, word count, and character limits.
 */
export function buildSubtitleCues(
  transcript: TranscriptDocument,
  options: SubtitleBuildOptions = {},
): SubtitleCue[] {
  const maxWords = Math.max(1, options.maxWordsPerCue ?? 6);
  const maxChars = Math.max(12, options.maxCharsPerCue ?? 42);
  const maxDurMs = Math.max(800, options.maxCueDurationMs ?? 3200);
  const pauseBreakMs = Math.max(120, options.pauseBreakMs ?? 450);

  const cues: SubtitleCue[] = [];
  let bucket: WordToken[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    const startMs = bucket[0]!.startMs;
    const rawEndMs = bucket[bucket.length - 1]!.endMs;
    const endMs = Math.max(startMs + 200, rawEndMs);
    const text = bucket
      .map((w) => w.punctuatedText.trim())
      .filter(Boolean)
      .join(" ");
    if (text) {
      cues.push({
        index: cues.length + 1,
        startMs,
        endMs,
        text,
        wordIds: bucket.map((w) => w.id),
      });
    }
    bucket = [];
  };

  for (const word of transcript.words) {
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1]!;
      const gapMs = word.startMs - prev.endMs;
      const nextDurMs = word.endMs - bucket[0]!.startMs;
      const nextChars =
        bucket.reduce((acc, w) => acc + w.punctuatedText.length + 1, 0) +
        word.punctuatedText.length;

      if (
        gapMs >= pauseBreakMs ||
        bucket.length >= maxWords ||
        nextChars > maxChars ||
        nextDurMs > maxDurMs
      ) {
        flush();
      }
    }

    bucket.push(word);

    if (endsSentence(word)) {
      flush();
    }
  }
  flush();

  // Prevent tiny timestamp overlaps between consecutive cues.
  for (let i = 0; i < cues.length - 1; i++) {
    const cur = cues[i]!;
    const next = cues[i + 1]!;
    if (cur.endMs > next.startMs) {
      cur.endMs = Math.max(cur.startMs + 100, next.startMs - 10);
    }
  }

  return cues;
}

export function generateSrt(
  transcript: TranscriptDocument,
  options?: SubtitleBuildOptions,
): string {
  const cues = buildSubtitleCues(transcript, options);
  if (cues.length === 0) {
    return "";
  }
  return (
    cues
      .map(
        (c) =>
          `${c.index}\n${formatSrtTimestamp(c.startMs)} --> ${formatSrtTimestamp(c.endMs)}\n${c.text}`,
      )
      .join("\n\n") + "\n"
  );
}

export function generateVtt(
  transcript: TranscriptDocument,
  options?: SubtitleBuildOptions,
): string {
  const cues = buildSubtitleCues(transcript, options);
  const body = cues
    .map(
      (c) =>
        `${formatVttTimestamp(c.startMs)} --> ${formatVttTimestamp(c.endMs)}\n${c.text}`,
    )
    .join("\n\n");
  return body ? `WEBVTT\n\n${body}\n` : "WEBVTT\n";
}

export interface StarterSocialCopy {
  title: string;
  caption: string;
  hashtags: string[];
}

const STOPWORDS = new Set([
  "about", "after", "again", "also", "been", "before", "being", "between",
  "could", "does", "doing", "down", "even", "from", "have", "here", "into",
  "just", "know", "like", "make", "more", "most", "much", "only", "other",
  "over", "really", "same", "should", "some", "something", "such", "than",
  "that", "their", "them", "then", "there", "these", "they", "thing", "this",
  "those", "through", "very", "want", "well", "were", "what", "when", "where",
  "which", "while", "will", "with", "would", "your",
]);

/**
 * Produces an instant offline starter title, caption, and hashtags from the
 * transcript so the Export modal is immediately populated before optional AI polish.
 */
export function generateStarterSocialCopy(
  transcript: TranscriptDocument | null,
  preset: ExportPlatformPreset = "reels_tiktok",
): StarterSocialCopy {
  const raw =
    transcript?.words
      .map((w) => w.punctuatedText || w.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim() ?? "";
  if (!raw) {
    return {
      title: "Untitled Short",
      caption: "",
      hashtags:
        preset === "linkedin_4_5"
          ? ["#buildinpublic", "#demo"]
          : ["#shorts", "#reels"],
    };
  }

  const firstSentence =
    raw.split(/(?<=[.?!])\s+/)[0]?.trim() ?? raw.slice(0, 80);
  const title =
    firstSentence.length <= 72
      ? firstSentence
      : `${firstSentence.slice(0, 69).trimEnd()}…`;

  const freq = new Map<string, number>();
  for (const w of raw.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)) {
    if (w.length < 4 || STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  const topWords = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([word]) => `#${word}`);

  const platformTag =
    preset === "youtube_shorts"
      ? "#shorts"
      : preset === "reels_tiktok"
        ? "#reels"
        : preset === "linkedin_4_5"
          ? "#buildinpublic"
          : "#video";

  const hashtags = Array.from(new Set([...topWords, platformTag])).slice(0, 5);
  const caption =
    raw.length <= 220 ? raw : `${raw.slice(0, 217).trimEnd()}…`;

  return { title, caption, hashtags };
}
