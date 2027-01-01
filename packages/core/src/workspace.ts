import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AudioMixDocumentSchema,
  BrollDocumentSchema,
  EdlDocumentSchema,
  FaceTrackDocumentSchema,
  ProjectManifestSchema,
  ReframeDocumentSchema,
  RmsEnvelopeSchema,
  SourceClipsDocumentSchema,
  TranscriptDocumentSchema,
  VadTimelineSchema,
  VersionSegmentsDocumentSchema,
  VersionTreeDocumentSchema,
  type AudioMixDocument,
  type BrollDocument,
  type EdlDocument,
  type FaceTrackDocument,
  type PlannedSegment,
  type ProjectManifest,
  type ReframeDocument,
  type RmsEnvelope,
  type SourceClipsDocument,
  type TranscriptDocument,
  type VadTimeline,
  type VersionTreeDocument,
} from "./schema.js";

export function resolveWorkspaceDir(
  videoPath: string,
  overrideDir?: string,
): string {
  if (overrideDir) {
    return path.resolve(overrideDir);
  }
  const absVideo = path.resolve(videoPath);
  const dir = path.dirname(absVideo);
  const stem = path.basename(absVideo, path.extname(absVideo));
  return path.join(dir, `${stem}.shilp`);
}

export function workspacePaths(workspaceDir: string) {
  const root = path.resolve(workspaceDir);
  return {
    root,
    projectJson: path.join(root, "project.json"),
    transcriptJson: path.join(root, "transcript.json"),
    rmsJson: path.join(root, "rms.json"),
    vadJson: path.join(root, "vad.json"),
    facesJson: path.join(root, "faces.json"),
    reframeJson: path.join(root, "reframe.json"),
    brollJson: path.join(root, "broll.json"),
    audioJson: path.join(root, "audio.json"),
    sourcesJson: path.join(root, "sources.json"),
    studioDb: path.join(root, "studio.db"),
    edlJson: path.join(root, "edl.json"),
    versionsJson: path.join(root, "versions.json"),
    versionsDir: path.join(root, "versions"),
    compositionsDir: path.join(root, "compositions"),
    revisionsDir: path.join(root, "revisions"),
    cacheDir: path.join(root, ".cache"),
    sourcesDir: path.join(root, "sources"),
    assetsDir: path.join(root, "assets"),
    stockAssetsDir: path.join(root, "assets", "stock"),
    webAssetsDir: path.join(root, "assets", "web"),
    generatedAssetsDir: path.join(root, "assets", "generated"),
    uploadAssetsDir: path.join(root, "assets", "uploads"),
    audioAssetsDir: path.join(root, "assets", "audio"),
    outputDir: path.join(root, "output"),
    exportsDir: path.join(root, "exports"),
    currentOutputMp4: path.join(root, "output", "current.mp4"),
    defaultOutputMp4: path.join(root, "output", "rough-cut.mp4"),
    defaultReframedMp4: path.join(root, "output", "reframed.mp4"),
    defaultBrollMp4: path.join(root, "output", "broll.mp4"),
    defaultAudioMp4: path.join(root, "output", "audio-enhanced.mp4"),
    assembledSourceMp4: path.join(root, "sources", "assembled-master.mp4"),
    defaultContactSheetPng: path.join(root, ".cache", "contact-sheet.png"),
  };
}

export function versionPaths(workspaceDir: string, versionId: string) {
  const dir = path.join(workspacePaths(workspaceDir).versionsDir, versionId);
  return {
    dir,
    outputMp4: path.join(dir, "output.mp4"),
    edlJson: path.join(dir, "edl.json"),
    brollJson: path.join(dir, "broll.json"),
    reframeJson: path.join(dir, "reframe.json"),
    audioJson: path.join(dir, "audio.json"),
    sourcesJson: path.join(dir, "sources.json"),
    segmentsJson: path.join(dir, "segments.json"),
    compositionSnapshotDir: path.join(dir, "composition"),
  };
}

export function compositionPaths(workspaceDir: string, name: string) {
  const dir = path.join(workspacePaths(workspaceDir).compositionsDir, name);
  const mediaDir = path.join(dir, "media");
  return {
    dir,
    indexHtml: path.join(dir, "index.html"),
    contextJson: path.join(dir, "context.json"),
    contextJs: path.join(dir, "context.js"),
    hyperframesJson: path.join(dir, "hyperframes.json"),
    mediaDir,
    baseVideoLink: path.join(mediaDir, "base.mp4"),
    assetsLink: path.join(mediaDir, "assets"),
  };
}

export async function ensureWorkspaceLayout(
  workspaceDir: string,
): Promise<ReturnType<typeof workspacePaths>> {
  const paths = workspacePaths(workspaceDir);
  await Promise.all([
    mkdir(paths.root, { recursive: true }),
    mkdir(paths.sourcesDir, { recursive: true }),
    mkdir(paths.revisionsDir, { recursive: true }),
    mkdir(paths.cacheDir, { recursive: true }),
    mkdir(paths.outputDir, { recursive: true }),
    mkdir(paths.exportsDir, { recursive: true }),
  ]);
  return paths;
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

async function readJson(filePath: string): Promise<unknown> {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw);
}

export async function writeProjectManifest(
  workspaceDir: string,
  manifest: ProjectManifest,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.projectJson, ProjectManifestSchema.parse(manifest));
}

export async function readProjectManifest(
  workspaceDir: string,
): Promise<ProjectManifest> {
  const paths = workspacePaths(workspaceDir);
  return ProjectManifestSchema.parse(await readJson(paths.projectJson));
}

export async function writeTranscript(
  workspaceDir: string,
  transcript: TranscriptDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(
    paths.transcriptJson,
    TranscriptDocumentSchema.parse(transcript),
  );
}

export async function readTranscript(
  workspaceDir: string,
): Promise<TranscriptDocument> {
  const paths = workspacePaths(workspaceDir);
  return TranscriptDocumentSchema.parse(await readJson(paths.transcriptJson));
}

export async function writeRmsEnvelope(
  workspaceDir: string,
  rms: RmsEnvelope,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.rmsJson, RmsEnvelopeSchema.parse(rms));
}

export async function readRmsEnvelope(
  workspaceDir: string,
): Promise<RmsEnvelope> {
  const paths = workspacePaths(workspaceDir);
  return RmsEnvelopeSchema.parse(await readJson(paths.rmsJson));
}

export async function writeVadTimeline(
  workspaceDir: string,
  vad: VadTimeline,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.vadJson, VadTimelineSchema.parse(vad));
}

export async function readVadTimeline(
  workspaceDir: string,
): Promise<VadTimeline | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.vadJson)) {
    return undefined;
  }
  return VadTimelineSchema.parse(await readJson(paths.vadJson));
}

export async function writeFaceTrack(
  workspaceDir: string,
  faceTrack: FaceTrackDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.facesJson, FaceTrackDocumentSchema.parse(faceTrack));
}

export async function readFaceTrack(
  workspaceDir: string,
): Promise<FaceTrackDocument | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.facesJson)) {
    return undefined;
  }
  return FaceTrackDocumentSchema.parse(await readJson(paths.facesJson));
}

export async function writeBrollDocument(
  workspaceDir: string,
  broll: BrollDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.brollJson, BrollDocumentSchema.parse(broll));
}

export async function readBrollDocument(
  workspaceDir: string,
): Promise<BrollDocument | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.brollJson)) {
    return undefined;
  }
  return BrollDocumentSchema.parse(await readJson(paths.brollJson));
}

export async function writeEdl(
  workspaceDir: string,
  edl: EdlDocument,
  saveSnapshot = true,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  const parsed = EdlDocumentSchema.parse(edl);
  await writeJson(paths.edlJson, parsed);
  if (saveSnapshot) {
    const revFile = path.join(
      paths.revisionsDir,
      `rev-${String(parsed.revision).padStart(4, "0")}.json`,
    );
    await writeJson(revFile, parsed);
  }
}

export async function readEdl(workspaceDir: string): Promise<EdlDocument> {
  const paths = workspacePaths(workspaceDir);
  return EdlDocumentSchema.parse(await readJson(paths.edlJson));
}

export async function listEdlRevisions(workspaceDir: string): Promise<number[]> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.revisionsDir)) {
    return [];
  }
  const entries = await readdir(paths.revisionsDir);
  const revisions: number[] = [];
  for (const name of entries) {
    const match = name.match(/^rev-(\d+)\.json$/);
    if (match?.[1]) {
      revisions.push(Number.parseInt(match[1], 10));
    }
  }
  return revisions.sort((a, b) => a - b);
}

export async function readPreviousEdlRevision(
  workspaceDir: string,
  currentRevision: number,
): Promise<EdlDocument | undefined> {
  const revisions = await listEdlRevisions(workspaceDir);
  let target: number | undefined;
  for (const rev of revisions) {
    if (rev < currentRevision) {
      target = rev;
    }
  }
  if (target === undefined) {
    return undefined;
  }
  const paths = workspacePaths(workspaceDir);
  const revFile = path.join(
    paths.revisionsDir,
    `rev-${String(target).padStart(4, "0")}.json`,
  );
  if (!existsSync(revFile)) {
    return undefined;
  }
  return EdlDocumentSchema.parse(await readJson(revFile));
}

export async function readVersionEdl(
  workspaceDir: string,
  versionId: string,
): Promise<EdlDocument | undefined> {
  const vp = versionPaths(workspaceDir, versionId);
  if (!existsSync(vp.edlJson)) {
    return undefined;
  }
  return EdlDocumentSchema.parse(await readJson(vp.edlJson));
}

export async function writeReframeDocument(
  workspaceDir: string,
  reframe: ReframeDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.reframeJson, ReframeDocumentSchema.parse(reframe));
}

export async function readReframeDocument(
  workspaceDir: string,
): Promise<ReframeDocument | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.reframeJson)) {
    return undefined;
  }
  return ReframeDocumentSchema.parse(await readJson(paths.reframeJson));
}

export async function writeVersionTree(
  workspaceDir: string,
  tree: VersionTreeDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.versionsJson, VersionTreeDocumentSchema.parse(tree));
}

export async function readVersionTree(
  workspaceDir: string,
): Promise<VersionTreeDocument | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.versionsJson)) {
    return undefined;
  }
  return VersionTreeDocumentSchema.parse(await readJson(paths.versionsJson));
}

export async function writeVersionSegments(
  workspaceDir: string,
  versionId: string,
  segments: PlannedSegment[],
): Promise<void> {
  const vp = versionPaths(workspaceDir, versionId);
  await mkdir(vp.dir, { recursive: true });
  await writeJson(
    vp.segmentsJson,
    VersionSegmentsDocumentSchema.parse({ version: 1, segments }),
  );
}

export async function readVersionSegments(
  workspaceDir: string,
  versionId: string,
): Promise<PlannedSegment[] | undefined> {
  const vp = versionPaths(workspaceDir, versionId);
  if (!existsSync(vp.segmentsJson)) {
    return undefined;
  }
  const parsed = VersionSegmentsDocumentSchema.parse(
    await readJson(vp.segmentsJson),
  );
  return parsed.segments;
}

export async function writeAudioMixDocument(
  workspaceDir: string,
  doc: AudioMixDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.audioJson, AudioMixDocumentSchema.parse(doc));
}

export async function readAudioMixDocument(
  workspaceDir: string,
): Promise<AudioMixDocument | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.audioJson)) {
    return undefined;
  }
  return AudioMixDocumentSchema.parse(await readJson(paths.audioJson));
}

export async function writeSourceClipsDocument(
  workspaceDir: string,
  doc: SourceClipsDocument,
): Promise<void> {
  const paths = await ensureWorkspaceLayout(workspaceDir);
  await writeJson(paths.sourcesJson, SourceClipsDocumentSchema.parse(doc));
}

export async function readSourceClipsDocument(
  workspaceDir: string,
): Promise<SourceClipsDocument | undefined> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.sourcesJson)) {
    return undefined;
  }
  return SourceClipsDocumentSchema.parse(await readJson(paths.sourcesJson));
}
