<script setup lang="ts">
import { normalizeWebSearchPolicy } from "../../../../../modules/ai/web-search-policy";
import { serializeTriggerConfig } from "../../utils/workflow-trigger-config";
import { workflowDataEdges } from "../../utils/workflow-data-edges";
import { isCanvasShortcut } from "../../utils/keyboard-scope";
import { executionPolicy } from "../../../../../modules/ai/execution-policy";
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unused-expressions */
import { nextTick, ref, watch } from "vue";
import { VueFlow, type Connection, useVueFlow } from "@vue-flow/core";
import { MarkerType } from "@vue-flow/core";
import { Background } from "@vue-flow/background";
import { Controls } from "@vue-flow/controls";
import { MiniMap } from "@vue-flow/minimap";
import dagre from "@dagrejs/dagre";
import WorkflowNode from "./WorkflowNode.vue";
import WorkflowEdge from "./WorkflowEdge.vue";
import NodeCreator from "./NodeCreator.vue";
import NodeInspector from "./NodeInspector.vue";
import DismissibleMessage from "../DismissibleMessage.vue";
import "@vue-flow/core/dist/style.css";

interface Port {
  name: string;
  label: string;
  type: string;
  required?: boolean;
}
interface Block {
  type: string;
  version: number;
  name: string;
  description: string;
  category: string;
  inputs: Port[];
  outputs: Port[];
  config: any[];
  branches?: Array<{ name: string; label: string }>;
}
const props = defineProps<{
  blocks: Block[];
  workflowId?: string;
  workflowName?: string;
  definition?: any;
  /** "保存并发布" when saving publishes to an enabled workflow. */
  saveLabel?: string;
}>();
const emit = defineEmits<{
  (event: "create", name: string, definition: any): void;
  (event: "version", name: string, definition: any): void;
  (event: "change", name: string, definition: any): void;
}>();
const branchHandles = new Set(["true", "false", "no-speech", "unsupported"]);
const nodes = ref<any[]>([]);
const edges = ref<any[]>([]);
const selected = ref<any | null>(null);
const selectedEdgeId = ref("");
const config = ref<Record<string, any>>({});
const creatorOpen = ref(false);
const creatorPosition = ref({ x: 120, y: 120 });
const creatorPanelPosition = ref({ x: 12, y: 12 });
const stageElement = ref<HTMLElement | null>(null);
const hydratedDefinition = ref("");
const copiedNode = ref<any | null>(null);
const history = ref<string[]>([]);
const future = ref<string[]>([]);
const pendingConnection = ref<{ source: string; handle: string } | null>(null);
const changeTrackingReady = ref(false);
const trackedSnapshot = ref("");
const { flowToScreenCoordinate, screenToFlowCoordinate } = useVueFlow();

function blockFor(type: string): Block {
  return (
    props.blocks.find((item) => item.type === type) ?? {
      type,
      version: 1,
      name: type,
      description: "未知动作",
      category: "",
      inputs: [],
      outputs: [],
      config: [],
    }
  );
}
function defaultConfig(block: Block): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const item of block.config)
    values[item.name] =
      item.type === "boolean"
        ? false
        : item.type === "select"
          ? (item.options?.[0]?.value ?? "")
          : item.type === "select-array"
            ? []
            : item.name === "promptTemplate"
              ? "请根据聊天上下文回答当前消息。"
              : "";
  if (block.type === "render-text")
    values.template = "{{context.event.message.text}}";
  if (block.type === "ai-chat")
    Object.assign(values, {
      maxOutputTokens: executionPolicy.chat.maxTokens,
      targetOutputCharacters: executionPolicy.chat.targetCharacters,
      temperature: null,
      includeLoadedContext: true,
    });
  if (block.type === "reply") {
    const aiNode = nodes.value.find(
      (item) => item.data.block.type === "ai-chat",
    );
    Object.assign(values, {
      text: aiNode
        ? `{{context.outputs.${aiNode.id}.text}}`
        : "{{context.event.message.text}}",
      replyToSourceMessage: false,
      retry: { maxAttempts: 2, initialDelayMs: 250 },
    });
  }
  if (block.type === "end") values.result = "succeeded";
  if (block.type === "message-trigger")
    Object.assign(values, {
      provider: "",
      chatIds: [],
      senderIds: [],
      contentTypes: [],
      includeFromMe: false,
      enabled: false,
      textKind: "prefix",
      textValue: "",
    });
  return values;
}
function snapshot() {
  return JSON.stringify({
    nodes: nodes.value,
    edges: edges.value,
  });
}
function persistedSnapshot() {
  return JSON.stringify({
    name: props.workflowName ?? "",
    nodes: nodes.value.map((node) => ({
      id: node.id,
      position: node.position,
      label: node.data.label,
      type: node.data.block.type,
      config: node.data.config,
      inputs: node.data.inputs,
    })),
    edges: edges.value.map((edge) => ({
      id: edge.id,
      source: edge.source,
      sourceHandle: edge.sourceHandle,
      target: edge.target,
      targetHandle: edge.targetHandle,
      kind: edge.kind,
    })),
  });
}
function recordHistory() {
  history.value.push(snapshot());
  if (history.value.length > 50) history.value.shift();
  future.value = [];
}
function restore(raw: string) {
  const value = JSON.parse(raw);
  nodes.value = value.nodes;
  edges.value = value.edges;
  selected.value = null;
  config.value = {};
}
function undo() {
  const previous = history.value.pop();
  if (!previous) return;
  future.value.push(snapshot());
  restore(previous);
}
function redo() {
  const next = future.value.pop();
  if (!next) return;
  history.value.push(snapshot());
  restore(next);
}
function addBlock(block: Block, position = creatorPosition.value) {
  if (
    block.type === "message-trigger" &&
    nodes.value.some((item) => item.data.block.type === block.type)
  )
    return;
  recordHistory();
  const id = `${block.type}-${Date.now()}`;
  const node = {
    id,
    type: "action",
    position: { x: position.x, y: position.y },
    data: {
      label: block.name,
      block,
      config: defaultConfig(block),
      inputs: {},
    },
  };
  nodes.value.push(node);
  if (pendingConnection.value) {
    const pending = pendingConnection.value;
    const source = nodes.value.find((item) => item.id === pending.source);
    if (source) {
      edges.value.push({
        id: `${pending.source}-${id}-${pending.handle}`,
        source: pending.source,
        sourceHandle: pending.handle,
        target: id,
        targetHandle: "control",
        kind:
          pending.handle === "failure"
            ? "failure"
            : branchHandles.has(pending.handle)
              ? "branch"
              : "success",
        type: "workflow",
      });
    }
    pendingConnection.value = null;
  }
  selected.value = node;
  config.value = { ...node.data.config };
  creatorOpen.value = false;
}
function openCreator(
  position = { x: 180, y: 160 },
  panelPosition?: { x: number; y: number },
) {
  creatorPosition.value = position;
  if (panelPosition) creatorPanelPosition.value = panelPosition;
  creatorOpen.value = true;
}
function openCreatorFromNode(nodeId: string, handle: string) {
  const source = nodes.value.find((item) => item.id === nodeId);
  pendingConnection.value = { source: nodeId, handle };
  const flowPosition = source
    ? { x: source.position.x + 320, y: source.position.y }
    : { x: 180, y: 160 };
  const screenPosition = flowToScreenCoordinate(flowPosition);
  const bounds = stageElement.value?.getBoundingClientRect();
  openCreator(
    flowPosition,
    bounds
      ? {
          x: Math.max(
            12,
            Math.min(bounds.width - 292, screenPosition.x - bounds.left),
          ),
          y: Math.max(
            12,
            Math.min(bounds.height - 300, screenPosition.y - bounds.top),
          ),
        }
      : undefined,
  );
}
function openCreatorAt(payload: any) {
  const event = payload?.event as MouseEvent | undefined;
  openCreator(
    event
      ? screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
      : undefined,
    event && stageElement.value
      ? {
          x: Math.max(
            12,
            Math.min(
              stageElement.value.clientWidth - 292,
              event.clientX - stageElement.value.getBoundingClientRect().left,
            ),
          ),
          y: Math.max(
            12,
            Math.min(
              stageElement.value.clientHeight - 300,
              event.clientY - stageElement.value.getBoundingClientRect().top,
            ),
          ),
        }
      : undefined,
  );
}
function selectNode(node: any) {
  selectedEdgeId.value = "";
  selected.value = node;
  config.value = { ...(node.data.config ?? {}) };
}
function updateInput(port: string, value: any) {
  if (!selected.value) return;
  recordHistory();
  const targetId = selected.value.id;
  const nextInputs = {
    ...(selected.value.data.inputs ?? {}),
    [port]: value,
  };
  nodes.value = nodes.value.map((node) =>
    node.id === targetId
      ? { ...node, data: { ...node.data, inputs: nextInputs } }
      : node,
  );
  selected.value = nodes.value.find((node) => node.id === targetId) ?? null;
  edges.value = edges.value.filter(
    (edge) =>
      !(
        edge.kind === "data" &&
        edge.target === targetId &&
        edge.targetHandle === `input:${port}`
      ),
  );
  if (value?.kind === "output") {
    const source = nodes.value.find((node) => node.id === value.blockId);
    if (source) {
      edges.value.push({
        id: `${source.id}-${targetId}-${port}`,
        source: source.id,
        sourceHandle: `output:${value.port}`,
        target: targetId,
        targetHandle: `input:${port}`,
        kind: "data",
        type: "workflow",
      });
    }
  }
}
/** Shown after a delete so the existing undo is discoverable. */
const removedNotice = ref<string | null>(null);
let removedTimer: ReturnType<typeof setTimeout> | undefined;
function announceRemoval(label: string) {
  removedNotice.value = label;
  clearTimeout(removedTimer);
  removedTimer = setTimeout(() => (removedNotice.value = null), 8000);
}
function undoRemoval() {
  removedNotice.value = null;
  undo();
}
function removeSelected() {
  if (!selected.value) return;
  if (selected.value.data.block.type === "message-trigger") return;
  recordHistory();
  announceRemoval(String(selected.value.data.label ?? "动作块"));
  const id = selected.value.id;
  nodes.value = nodes.value.filter((node) => node.id !== id);
  edges.value = edges.value.filter(
    (edge) => edge.source !== id && edge.target !== id,
  );
  selected.value = null;
  config.value = {};
}
function portType(node: any, handle: string | null | undefined): string {
  if (!handle) return "control";
  if (
    handle === "control" ||
    handle === "success" ||
    handle === "failure" ||
    branchHandles.has(handle)
  )
    return "control";
  const [mode, name] = handle.split(":");
  const port =
    mode === "input"
      ? node.data.block.inputs.find((item: Port) => item.name === name)
      : node.data.block.outputs.find((item: Port) => item.name === name);
  return port?.type ?? "control";
}
function hasPath(
  from: string,
  target: string,
  visited = new Set<string>(),
): boolean {
  if (from === target) return true;
  if (visited.has(from)) return false;
  visited.add(from);
  return edges.value
    .filter((edge) => edge.source === from && edge.kind !== "data")
    .some((edge) => hasPath(edge.target, target, visited));
}
function isValidConnection(connection: Connection): boolean {
  if (
    !connection.source ||
    !connection.target ||
    connection.source === connection.target
  )
    return false;
  const source = nodes.value.find((node) => node.id === connection.source);
  const target = nodes.value.find((node) => node.id === connection.target);
  if (
    !source ||
    !target ||
    !connection.sourceHandle ||
    !connection.targetHandle
  )
    return false;
  if (hasPath(connection.target, connection.source)) return false;
  const sourceType = portType(source, connection.sourceHandle);
  const targetType = portType(target, connection.targetHandle);
  if (
    connection.sourceHandle.startsWith("output:") &&
    !connection.targetHandle.startsWith("input:")
  )
    return false;
  if (
    !connection.sourceHandle.startsWith("output:") &&
    connection.targetHandle !== "control"
  )
    return false;
  if (
    sourceType === targetType ||
    sourceType === "control" ||
    targetType === "string"
  )
    return true;
  return false;
}
function connect(connection: Connection) {
  if (!isValidConnection(connection)) return;
  recordHistory();
  const source = nodes.value.find((node) => node.id === connection.source);
  const target = nodes.value.find((node) => node.id === connection.target);
  const data = connection.sourceHandle?.startsWith("output:");
  if (
    data &&
    source &&
    target &&
    connection.targetHandle?.startsWith("input:") &&
    connection.sourceHandle
  ) {
    const input = connection.targetHandle.slice(6);
    const output = connection.sourceHandle.slice(7);
    target.data.inputs = {
      ...(target.data.inputs ?? {}),
      [input]: { kind: "output", blockId: source.id, port: output },
    };
  }
  const kind =
    connection.sourceHandle === "failure"
      ? "failure"
      : branchHandles.has(connection.sourceHandle ?? "")
        ? "branch"
        : data
          ? "data"
          : "success";
  edges.value = [
    ...edges.value.filter(
      (edge) =>
        !(
          kind === "data" &&
          edge.target === connection.target &&
          edge.targetHandle === connection.targetHandle
        ),
    ),
    { ...connection, kind, type: "workflow" },
  ];
}
function deleteEdge(id: string) {
  const edge = edges.value.find((item) => item.id === id);
  if (!edge) return;
  recordHistory();
  edges.value = edges.value.filter((item) => item.id !== id);
  if (edge.kind === "data") {
    const target = nodes.value.find((node) => node.id === edge.target);
    const input = edge.targetHandle?.slice(6);
    if (target && input) {
      target.data.inputs = { ...(target.data.inputs ?? {}) };
      delete target.data.inputs[input];
    }
  }
}
function tidy() {
  if (!nodes.value.length) return;
  recordHistory();
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", nodesep: 70, ranksep: 130 });
  graph.setDefaultEdgeLabel(() => ({}));
  nodes.value.forEach((node) =>
    graph.setNode(node.id, { width: 300, height: 190 }),
  );
  edges.value
    .filter((edge) => edge.kind !== "data")
    .forEach((edge) => graph.setEdge(edge.source, edge.target));
  dagre.layout(graph);
  nodes.value = nodes.value.map((node) => {
    const point = graph.node(node.id);
    return point
      ? { ...node, position: { x: point.x - 115, y: point.y - 75 } }
      : node;
  });
}
function ensureControlEdgeSpacing() {
  const nodeWidth = 260;
  const gap = 72;
  const byId = new Map(nodes.value.map((node) => [node.id, node]));
  // Older saved layouts can place cards directly beside each other. Nudge
  // only overlapping control targets so their edges remain visible while
  // preserving any deliberate spacing and vertical arrangement.
  for (const edge of edges.value) {
    if (edge.kind === "data") continue;
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) continue;
    const requiredX = source.position.x + nodeWidth + gap;
    if (
      target.position.x < requiredX &&
      Math.abs(target.position.y - source.position.y) < 100
    )
      target.position.x = requiredX;
  }
}
function configFor(node: any) {
  return node.id === selected.value?.id
    ? config.value
    : (node.data.config ?? {});
}
function toDefinition() {
  const inputsByNode = new Map(
    nodes.value.map((node) => [node.id, { ...(node.data.inputs ?? {}) }]),
  );
  for (const edge of edges.value) {
    if (
      edge.kind !== "data" ||
      !edge.sourceHandle?.startsWith("output:") ||
      !edge.targetHandle?.startsWith("input:")
    )
      continue;
    const inputs = inputsByNode.get(edge.target);
    if (inputs) {
      inputs[edge.targetHandle.slice(6)] = {
        kind: "output",
        blockId: edge.source,
        port: edge.sourceHandle.slice(7),
      };
    }
  }
  const next = new Map(
    edges.value
      .filter((edge) => edge.kind === "success")
      .map((edge) => [edge.source, edge.target]),
  );
  const failure = new Map(
    edges.value
      .filter((edge) => edge.kind === "failure")
      .map((edge) => [edge.source, edge.target]),
  );
  const onTrue = new Map(
    edges.value
      .filter((edge) => edge.sourceHandle === "true")
      .map((edge) => [edge.source, edge.target]),
  );
  const onFalse = new Map(
    edges.value
      .filter((edge) => edge.sourceHandle === "false")
      .map((edge) => [edge.source, edge.target]),
  );
  const branchTarget = (handle: string) =>
    new Map(
      edges.value
        .filter((edge) => edge.sourceHandle === handle)
        .map((edge) => [edge.source, edge.target]),
    );
  const onNoSpeech = branchTarget("no-speech");
  const onUnsupported = branchTarget("unsupported");
  const runtimeNodes = nodes.value.map((node) => {
    const nodeConfig = configFor(node);
    if (node.data.block.type === "ai-chat")
      nodeConfig.webSearch = normalizeWebSearchPolicy(nodeConfig.webSearch);
    const common = {
      id: node.id,
      version: 1,
      position: node.position,
      config: nodeConfig,
      inputs: inputsByNode.get(node.id) ?? {},
    };
    if (node.data.block.type === "message-trigger")
      return {
        ...common,
        type: "message-trigger",
        config: serializeTriggerConfig(nodeConfig),
        ...(next.get(node.id) ? { onSuccess: next.get(node.id) } : {}),
      };
    if (node.data.block.type === "condition")
      return {
        ...common,
        type: "condition",
        ...(onTrue.get(node.id) ? { onTrue: onTrue.get(node.id) } : {}),
        ...(onFalse.get(node.id) ? { onFalse: onFalse.get(node.id) } : {}),
      };
    if (node.data.block.type === "end") return { ...common, type: "end" };
    if (node.data.block.type === "transcribe-audio")
      return {
        ...common,
        type: "transcribe-audio",
        ...(next.get(node.id) ? { onSuccess: next.get(node.id) } : {}),
        ...(onNoSpeech.get(node.id)
          ? { onNoSpeech: onNoSpeech.get(node.id) }
          : {}),
        ...(onUnsupported.get(node.id)
          ? { onUnsupported: onUnsupported.get(node.id) }
          : {}),
        ...(failure.get(node.id) ? { onFailure: failure.get(node.id) } : {}),
      };
    return {
      ...common,
      type: node.data.block.type,
      ...(next.get(node.id) ? { onSuccess: next.get(node.id) } : {}),
      ...(failure.get(node.id) ? { onFailure: failure.get(node.id) } : {}),
    };
  });
  return {
    schemaVersion: "1",
    name: props.workflowName || "New workflow",
    startNodeId:
      nodes.value.find((node) => node.data.block.type === "message-trigger")
        ?.id ??
      nodes.value[0]?.id ??
      "",
    maxSteps: 64,
    nodes: runtimeNodes,
  };
}
const saveValidationError = ref("");
function save() {
  saveValidationError.value = "";
  for (const node of nodes.value) {
    const config = configFor(node);
    if (
      node.data.block.type === "message-trigger" &&
      config.idle?.enabled &&
      (!Number.isInteger(config.idle.idleMinutes) ||
        config.idle.idleMinutes < 2 ||
        config.idle.idleMinutes > 360)
    ) {
      saveValidationError.value = "空闲时长必须为 2～360 分钟的整数。";
      return;
    }
    if (
      node.data.block.type === "message-trigger" &&
      config.idle?.enabled &&
      (!Number.isInteger(config.idle.dailyLimit) ||
        config.idle.dailyLimit < 2 ||
        config.idle.dailyLimit > 666)
    ) {
      saveValidationError.value = "每日上限必须为 2～666 次的整数。";
      return;
    }
    if (
      node.data.block.type === "message-trigger" &&
      config._chatSelectionMode &&
      !config.chatIds?.length
    ) {
      saveValidationError.value =
        "聊天范围：选择“仅选定聊天”时，请至少勾选一个聊天。";
      return;
    }
  }
  const definition = toDefinition();
  if (props.definition) emit("version", props.workflowName ?? "", definition);
  else emit("create", props.workflowName ?? "", definition);
}
function hydrate(definition: any) {
  if (!definition || hydratedDefinition.value === JSON.stringify(definition))
    return;
  const sourceNodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  nodes.value = sourceNodes.map((item: any, index: number) => {
    const block = blockFor(item.type);
    return {
      id: item.id,
      type: "action",
      position: item.position ?? { x: 80 + index * 260, y: 100 },
      data: {
        label: block.name,
        block,
        config:
          item.type === "message-trigger"
            ? {
                ...(item.config ?? {}),
                textKind: item.config?.text?.kind ?? "prefix",
                textValue: item.config?.text?.value ?? "",
              }
            : { ...(item.config ?? {}) },
        inputs: item.inputs ?? {},
      },
    };
  });
  const result: any[] = [];
  for (const item of sourceNodes) {
    for (const [kind, target] of [
      ["success", item.onSuccess],
      ["failure", item.onFailure],
      ["true", item.onTrue],
      ["false", item.onFalse],
      ["no-speech", item.onNoSpeech],
      ["unsupported", item.onUnsupported],
    ] as const)
      if (typeof target === "string")
        result.push({
          id: `${item.id}-${kind}-${target}`,
          source: item.id,
          sourceHandle: kind,
          target,
          targetHandle: "control",
          kind,
          type: "workflow",
        });
  }
  result.push(...workflowDataEdges(sourceNodes));
  edges.value = result;
  ensureControlEdgeSpacing();
  hydratedDefinition.value = JSON.stringify(definition);
  trackedSnapshot.value = persistedSnapshot();
}
watch(
  () => props.definition,
  (definition) => {
    if (definition === undefined) {
      const block = blockFor("message-trigger");
      nodes.value = [
        {
          id: "message-trigger",
          type: "action",
          position: { x: 100, y: 220 },
          data: {
            label: block.name,
            block,
            config: defaultConfig(block),
            inputs: {},
          },
        },
      ];
      edges.value = [];
      selected.value = null;
      hydratedDefinition.value = "";
      return;
    }
    hydrate(definition);
  },
  { immediate: true, deep: true },
);
void nextTick(() => {
  trackedSnapshot.value = persistedSnapshot();
  changeTrackingReady.value = true;
});
watch(
  [nodes, edges, () => props.workflowName],
  () => {
    if (!changeTrackingReady.value) return;
    const nextSnapshot = persistedSnapshot();
    if (nextSnapshot === trackedSnapshot.value) return;
    trackedSnapshot.value = nextSnapshot;
    emit("change", props.workflowName ?? "", toDefinition());
  },
  { deep: true },
);
watch(
  config,
  (value) => {
    if (selected.value) selected.value.data.config = { ...value };
  },
  { deep: true },
);
function focusCanvas(event: PointerEvent) {
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest(
      'input, textarea, select, button, a, [contenteditable], [role="textbox"], [role="dialog"]',
    )
  )
    return;
  stageElement.value?.focus({ preventScroll: true });
}
function onKeydown(event: KeyboardEvent) {
  if (!isCanvasShortcut(event)) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    event.shiftKey ? redo() : undo();
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "c" &&
    selected.value
  ) {
    event.preventDefault();
    copiedNode.value = JSON.parse(JSON.stringify(selected.value));
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "v" &&
    copiedNode.value
  ) {
    event.preventDefault();
    addBlock(copiedNode.value.data.block, {
      x: copiedNode.value.position.x + 40,
      y: copiedNode.value.position.y + 40,
    });
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    if (selectedEdgeId.value) deleteEdge(selectedEdgeId.value);
    else removeSelected();
  }
}
</script>

<template>
  <DismissibleMessage
    v-if="saveValidationError"
    error
    @close="saveValidationError = ''"
    >{{ saveValidationError }}</DismissibleMessage
  >
  <p v-if="removedNotice" class="workflow-undo-notice" role="status">
    已删除「{{ removedNotice }}」<button
      class="button secondary tiny"
      type="button"
      @click="undoRemoval"
    >
      撤销
    </button>
  </p>
  <div class="workflow-editor-v2" @keydown="onKeydown">
    <div class="workflow-toolbar">
      <button class="button secondary" type="button" @click="openCreator()">
        ＋ 添加动作</button
      ><button class="button secondary" type="button" @click="tidy">
        自动整理</button
      ><button
        class="button secondary"
        type="button"
        :disabled="!history.length"
        @click="undo"
      >
        撤销</button
      ><button
        class="button secondary"
        type="button"
        :disabled="!future.length"
        @click="redo"
      >
        重做</button
      ><button
        class="button primary workflow-save-button"
        type="button"
        @click="save"
      >
        {{ props.saveLabel ?? "保存" }}
      </button>
    </div>
    <div
      ref="stageElement"
      class="workflow-stage"
      tabindex="-1"
      @pointerdown="focusCanvas"
    >
      <NodeCreator
        :blocks="props.blocks"
        :open="creatorOpen"
        :position="creatorPanelPosition"
        @close="creatorOpen = false"
        @select="(block) => addBlock(block)"
      />
      <VueFlow
        v-model:nodes="nodes"
        v-model:edges="edges"
        class="workflow-flow"
        fit-view-on-init
        :delete-key-code="null"
        selection-on-drag
        :multi-selection-key-code="'Shift'"
        :connection-line-options="{ markerEnd: MarkerType.ArrowClosed }"
        :is-valid-connection="isValidConnection"
        @connect="connect"
        @pane-click="openCreatorAt"
        @node-click="({ node }) => selectNode(node)"
        @edge-click="
          ({ edge }) => {
            selectedEdgeId = edge.id;
            selected = null;
          }
        "
      >
        <template #node-action="{ data, id }"
          ><WorkflowNode
            :data="data"
            @add="(handle) => openCreatorFromNode(id, handle)"
        /></template>
        <template #edge-workflow="edgeProps"
          ><WorkflowEdge v-bind="edgeProps" @delete="deleteEdge"
        /></template>
        <Background pattern-color="#cbd5e1" :gap="24" /><Controls /><MiniMap
          pannable
          zoomable
        />
        <svg>
          <defs>
            <marker
              id="workflow-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
            </marker>
          </defs>
        </svg>
      </VueFlow>
      <div v-if="!nodes.length && !creatorOpen" class="workflow-empty-state">
        <div class="workflow-empty-icon">＋</div>
        <strong>从一个动作开始</strong>
        <span>点击画布或“添加动作”，把第一个节点放到这里</span>
        <button class="button secondary" type="button" @click="openCreator()">
          添加第一个动作
        </button>
      </div>
      <NodeInspector
        :node="selected"
        :config="config"
        :workflow-id="workflowId"
        :references="
          nodes
            .filter((item) => item.id !== selected?.id)
            .flatMap((item) =>
              item.data.block.outputs.map((output: any) => ({
                value: `output:${item.id}:${output.name}`,
                label: `${item.data.label} / ${output.label}`,
              })),
            )
        "
        @close="selected = null"
        @remove="removeSelected"
        @update:input="updateInput"
        @update:name="
          (value) => {
            if (selected) selected.data.label = value;
          }
        "
      />
    </div>
  </div>
</template>
