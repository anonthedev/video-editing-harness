import type {
  HyperframesRenderMode,
  ProjectManifest,
  VersionKind,
  VersionMetadata,
  VersionNode,
  VersionStateFile,
  VersionTreeDocument,
} from "./schema.js";
import { formatMsAsSeconds } from "./transcript.js";

export const ROOT_VERSION_ID = "v0";
export const ROOT_VERSION_DELETE_ERROR = "Cannot delete root version `v0`.";

export function unknownVersionError(versionId: string): string {
  return `Unknown version id: \`${versionId}\`.`;
}

export function activeHeadDeleteError(versionId: string): string {
  return `Cannot delete active head version \`${versionId}\`; checkout another version first.`;
}

export function versionVideoMissingError(
  versionId: string,
  videoPath: string,
): string {
  return `Version \`${versionId}\` video file is missing: \`${videoPath}\`.`;
}

export function createInitialVersionTree(
  manifest: ProjectManifest,
): VersionTreeDocument {
  return {
    version: 1,
    nextId: 1,
    headId: ROOT_VERSION_ID,
    nodes: [
      {
        id: ROOT_VERSION_ID,
        parentId: null,
        createdAt: manifest.createdAt,
        kind: "source",
        reason: "Original source footage",
        videoPath: manifest.sourcePath,
        metadata: {
          durationMs: manifest.metadata.durationMs,
          width: manifest.metadata.width,
          height: manifest.metadata.height,
          fps: manifest.metadata.fps,
          hasAudio: manifest.metadata.hasAudio,
        },
        stateFiles: [],
        transcriptAligned: true,
      },
    ],
  };
}

export function getVersionNode(
  tree: VersionTreeDocument,
  versionId: string,
): VersionNode {
  const found = tree.nodes.find((node) => node.id === versionId);
  if (!found) {
    throw new Error(unknownVersionError(versionId));
  }
  return found;
}

export interface AddVersionNodeInput {
  parentId: string;
  kind: Exclude<VersionKind, "source">;
  videoPath: string;
  metadata: VersionMetadata;
  stateFiles: VersionStateFile[];
  transcriptAligned: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
  compositionName?: string;
  compositionMode?: HyperframesRenderMode;
  createdAt?: string;
}

export function allocateNextVersionId(tree: VersionTreeDocument): string {
  return `v${tree.nextId}`;
}

export function addVersionNode(
  tree: VersionTreeDocument,
  input: AddVersionNodeInput,
): { tree: VersionTreeDocument; node: VersionNode } {
  getVersionNode(tree, input.parentId);

  const id = allocateNextVersionId(tree);
  const trimmedLabel = input.label?.trim();
  const trimmedReason = input.reason?.trim();
  const trimmedPrompt = input.prompt?.trim();

  const node: VersionNode = {
    id,
    parentId: input.parentId,
    createdAt: input.createdAt ?? new Date().toISOString(),
    kind: input.kind,
    ...(trimmedLabel ? { label: trimmedLabel } : {}),
    ...(trimmedReason ? { reason: trimmedReason } : {}),
    ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
    ...(input.compositionName ? { compositionName: input.compositionName } : {}),
    ...(input.compositionMode ? { compositionMode: input.compositionMode } : {}),
    videoPath: input.videoPath,
    metadata: input.metadata,
    stateFiles: [...input.stateFiles],
    transcriptAligned: input.transcriptAligned,
  };

  const nextTree: VersionTreeDocument = {
    version: 1,
    nextId: tree.nextId + 1,
    headId: id,
    nodes: [...tree.nodes, node],
  };

  return { tree: nextTree, node };
}

export function checkoutVersionNode(
  tree: VersionTreeDocument,
  versionId: string,
): VersionTreeDocument {
  getVersionNode(tree, versionId);
  return {
    ...tree,
    headId: versionId,
  };
}

export function labelVersionNode(
  tree: VersionTreeDocument,
  versionId: string,
  label: string,
): { tree: VersionTreeDocument; node: VersionNode } {
  getVersionNode(tree, versionId);
  const trimmed = label.trim();
  let updatedNode: VersionNode | undefined;

  const nodes = tree.nodes.map((node) => {
    if (node.id !== versionId) {
      return node;
    }
    const next: VersionNode = { ...node };
    if (trimmed) {
      next.label = trimmed;
    } else {
      delete next.label;
    }
    updatedNode = next;
    return next;
  });

  return {
    tree: { ...tree, nodes },
    node: updatedNode!,
  };
}

export interface DeleteVersionResult {
  tree: VersionTreeDocument;
  deleted: VersionNode;
  reparentedChildIds: string[];
  newParentId: string;
}

export function deleteVersionNode(
  tree: VersionTreeDocument,
  versionId: string,
): DeleteVersionResult {
  if (versionId === ROOT_VERSION_ID) {
    throw new Error(ROOT_VERSION_DELETE_ERROR);
  }
  const target = getVersionNode(tree, versionId);
  if (tree.headId === versionId) {
    throw new Error(activeHeadDeleteError(versionId));
  }
  if (!target.parentId) {
    throw new Error(ROOT_VERSION_DELETE_ERROR);
  }

  const newParentId = target.parentId;
  const reparentedChildIds: string[] = [];

  const nodes: VersionNode[] = [];
  for (const node of tree.nodes) {
    if (node.id === versionId) {
      continue;
    }
    if (node.parentId === versionId) {
      reparentedChildIds.push(node.id);
      nodes.push({ ...node, parentId: newParentId });
    } else {
      nodes.push(node);
    }
  }

  return {
    tree: {
      version: 1,
      nextId: tree.nextId,
      headId: tree.headId,
      nodes,
    },
    deleted: target,
    reparentedChildIds,
    newParentId,
  };
}

export function getVersionLineage(
  tree: VersionTreeDocument,
  versionId: string,
): VersionNode[] {
  const byId = new Map(tree.nodes.map((node) => [node.id, node]));
  const chain: VersionNode[] = [];
  const visited = new Set<string>();
  let cursor: string | null = versionId;

  while (cursor !== null) {
    if (visited.has(cursor)) {
      throw new Error(`Cycle detected in version tree at \`${cursor}\`.`);
    }
    visited.add(cursor);
    const node = byId.get(cursor);
    if (!node) {
      throw new Error(unknownVersionError(cursor));
    }
    chain.push(node);
    cursor = node.parentId;
  }

  return chain.reverse();
}

export function getVersionChildren(
  tree: VersionTreeDocument,
  versionId: string,
): VersionNode[] {
  getVersionNode(tree, versionId);
  return tree.nodes.filter((node) => node.parentId === versionId);
}

export interface VersionTreeHierarchyNode {
  id: string;
  isHead: boolean;
  node: VersionNode;
  children: VersionTreeHierarchyNode[];
}

export function buildVersionTreeHierarchy(
  tree: VersionTreeDocument,
): VersionTreeHierarchyNode {
  const childrenByParent = new Map<string, VersionNode[]>();
  for (const node of tree.nodes) {
    if (node.parentId !== null) {
      const list = childrenByParent.get(node.parentId) ?? [];
      list.push(node);
      childrenByParent.set(node.parentId, list);
    }
  }

  const root = getVersionNode(tree, ROOT_VERSION_ID);
  const build = (node: VersionNode): VersionTreeHierarchyNode => {
    const kids = childrenByParent.get(node.id) ?? [];
    return {
      id: node.id,
      isHead: tree.headId === node.id,
      node,
      children: kids.map(build),
    };
  };

  return build(root);
}

function truncateNote(text: string, max = 64): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > max
    ? `${singleLine.slice(0, max - 3)}...`
    : singleLine;
}

function formatNodeLine(node: VersionNode, isHead: boolean): string {
  const headMark = isHead ? "* " : "";
  const labelPart = node.label ? ` "${node.label}"` : "";
  const dims = `${node.metadata.width}x${node.metadata.height}`;
  const dur = formatMsAsSeconds(node.metadata.durationMs);
  const note = node.reason ?? node.prompt;
  const notePart = note ? ` — ${truncateNote(note)}` : "";
  const alignedPart = node.transcriptAligned ? "" : " [transcript unaligned]";
  return `${headMark}${node.id} [${node.kind}]${labelPart} (${dur}, ${dims})${alignedPart}${notePart}`;
}

export function formatVersionTree(tree: VersionTreeDocument): string {
  const root = buildVersionTreeHierarchy(tree);
  const lines: string[] = [formatNodeLine(root.node, root.isHead)];

  const walk = (children: VersionTreeHierarchyNode[], prefix: string): void => {
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      const isLast = i === children.length - 1;
      const branch = isLast ? "└── " : "├── ";
      lines.push(`${prefix}${branch}${formatNodeLine(child.node, child.isHead)}`);
      const nextPrefix = `${prefix}${isLast ? "    " : "│   "}`;
      walk(child.children, nextPrefix);
    }
  };

  walk(root.children, "");
  return lines.join("\n");
}
