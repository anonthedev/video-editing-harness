import { readFile } from "node:fs/promises";
import type { RawAsrWord } from "@shilp/core";
import { resolveDeepgramApiKey } from "./env.js";

export interface TranscriptionResult {
  provider: string;
  model: string;
  language?: string;
  words: RawAsrWord[];
}

export interface Transcriber {
  transcribe(audioPath: string, mimeType: string): Promise<TranscriptionResult>;
}

interface DeepgramWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: number;
}

interface DeepgramResponse {
  results?: {
    channels?: Array<{
      detected_language?: string;
      alternatives?: Array<{
        words?: DeepgramWord[];
      }>;
    }>;
  };
}

export interface DeepgramTranscriberOptions {
  apiKey?: string;
  model?: string;
  endpoint?: string;
  fetchImpl?: typeof fetch;
  envSearchDirs?: string[];
}

export class DeepgramTranscriber implements Transcriber {
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly envSearchDirs?: string[];

  constructor(options: DeepgramTranscriberOptions = {}) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? "nova-3";
    this.endpoint = options.endpoint ?? "https://api.deepgram.com/v1/listen";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.envSearchDirs = options.envSearchDirs;
  }

  async transcribe(
    audioPath: string,
    mimeType = "audio/flac",
  ): Promise<TranscriptionResult> {
    const apiKey =
      this.apiKey !== undefined
        ? this.apiKey.trim()
        : resolveDeepgramApiKey(this.envSearchDirs);

    if (!apiKey) {
      throw new Error(
        "DEEPGRAM_API_KEY is missing. Set it in .env or your environment.",
      );
    }

    const audioBytes = await readFile(audioPath);
    const url = new URL(this.endpoint);
    url.searchParams.set("model", this.model);
    url.searchParams.set("smart_format", "true");
    url.searchParams.set("punctuate", "true");
    url.searchParams.set("filler_words", "true");
    url.searchParams.set("utterances", "true");

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: "POST",
        headers: {
          Authorization: `Token ${apiKey}`,
          "Content-Type": mimeType,
        },
        body: audioBytes,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Deepgram request failed (network error): ${msg}`);
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new Error(
        `Deepgram API returned HTTP ${response.status} ${response.statusText}${bodyText ? `: ${bodyText.slice(0, 300)}` : ""}`,
      );
    }

    const json = (await response.json()) as DeepgramResponse;
    const channel = json.results?.channels?.[0];
    const alt = channel?.alternatives?.[0];
    const rawWords = (alt?.words ?? []).map(
      (w): RawAsrWord => ({
        word: w.word ?? w.punctuated_word ?? "",
        punctuatedWord: w.punctuated_word ?? w.word ?? "",
        startSec: w.start ?? 0,
        endSec: w.end ?? w.start ?? 0,
        confidence: w.confidence ?? 1,
        ...(w.speaker !== undefined ? { speaker: w.speaker } : {}),
      }),
    );

    return {
      provider: "deepgram",
      model: this.model,
      ...(channel?.detected_language
        ? { language: channel.detected_language }
        : {}),
      words: rawWords,
    };
  }
}
