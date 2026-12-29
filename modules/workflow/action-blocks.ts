export type ActionBlockCategory =
  "control" | "data" | "context" | "ai" | "message" | "observe";
export type ActionValueType =
  | "string"
  | "number"
  | "boolean"
  | "json"
  | "messages"
  | "delivery"
  | "meme"
  | "generatedImage";

export interface ActionPortDefinition {
  name: string;
  label: string;
  type: ActionValueType;
  required?: boolean;
  description: string;
}

export interface ActionConfigDefinition {
  name: string;
  label: string;
  type:
    | "text"
    | "template"
    | "number"
    | "boolean"
    | "select"
    | "select-array"
    | "json";
  required?: boolean;
  options?: readonly { value: string; label: string }[];
  emptyLabel?: string;
  visibleWhen?: Readonly<{ field: string; equals: string | boolean }>;
  description: string;
}

export interface ActionBranchDefinition {
  name: string;
  label: string;
  description: string;
}

export interface ActionBlockDefinition {
  type: string;
  version: number;
  name: string;
  description: string;
  category: ActionBlockCategory;
  inputs: readonly ActionPortDefinition[];
  outputs: readonly ActionPortDefinition[];
  config: readonly ActionConfigDefinition[];
  branches?: readonly ActionBranchDefinition[];
}

const noInputs: readonly ActionPortDefinition[] = [];

export const actionBlockDefinitions: readonly ActionBlockDefinition[] = [
  {
    type: "message-trigger",
    version: 1,
    name: "收到消息",
    description: "当 BlueBubbles 收到符合条件的消息时启动工作流。",
    category: "message",
    inputs: [],
    outputs: [],
    config: [
      {
        name: "provider",
        label: "消息 Provider",
        type: "text",
        description: "留空使用默认消息 Provider。",
      },
      {
        name: "chatIds",
        label: "聊天范围",
        type: "select-array",
        emptyLabel: "全部聊天",
        description: "指定聊天，留空表示全部聊天。",
      },
      {
        name: "includeFromMe",
        label: "包含自己消息",
        type: "boolean",
        description: "是否接收自己发送的消息。",
      },
      {
        name: "senderIds",
        label: "发送者范围",
        type: "json",
        description: "指定发送者，留空表示全部发送者。",
      },
      {
        name: "contentTypes",
        label: "内容类型",
        type: "select-array",
        emptyLabel: "全部类型",
        options: [
          { value: "text", label: "文本" },
          { value: "attachment", label: "附件" },
          { value: "mixed", label: "混合" },
        ],
        description: "指定消息内容类型，留空表示全部类型。",
      },
      {
        name: "enabled",
        label: "启用触发器",
        type: "boolean",
        description: "启用工作流后是否接收匹配消息。",
      },
      {
        name: "voice",
        label: "语音入口",
        type: "boolean",
        description:
          "开启后，含语音附件的消息可不满足文本匹配内容而触发（需在工作流中添加“语音转写”节点）。聊天、发送者等其他限制仍生效；每条命中的语音都会产生识别费用。",
      },
      {
        name: "directSkipText",
        label: "私聊免唤醒词",
        type: "boolean",
        description:
          "开启后，私聊（一对一对话）中的消息无需满足文本匹配内容即可直接触发；群聊仍需满足文本匹配条件。聊天范围、发送者与时段等其他限制仍生效。",
      },
      {
        name: "textValue",
        label: "消息匹配内容",
        type: "text",
        description:
          "留空表示不限制消息文本。直接回复本工作流 Bot 消息时可不包含匹配内容，其他限制仍生效。",
      },
      {
        name: "textKind",
        label: "匹配方式",
        type: "select",
        options: [
          { value: "prefix", label: "前缀" },
          { value: "keyword", label: "包含关键词" },
          { value: "regex", label: "正则表达式" },
        ],
        description: "消息文本匹配方式。",
      },
    ],
  },
  {
    type: "condition",
    version: 1,
    name: "条件判断",
    description: "根据当前消息字段判断并选择 true 或 false 分支。",
    category: "control",
    inputs: [],
    outputs: [],
    config: [
      {
        name: "field",
        label: "字段",
        type: "select",
        required: true,
        options: [
          {
            value: "event.type",
            label: "触发类型（message / chat-idle / scheduled-task）",
          },
          { value: "message.text", label: "消息正文" },
          { value: "message.senderId", label: "发送者 ID" },
          { value: "message.contentType", label: "消息类型" },
          { value: "message.linkPreviewStatus", label: "链接预览状态" },
          { value: "chat.providerChatId", label: "Chat ID" },
        ],
        description: "事件字段。",
      },
      {
        name: "operator",
        label: "运算符",
        type: "select",
        required: true,
        options: [
          { value: "exists", label: "存在" },
          { value: "equals", label: "等于" },
          { value: "contains", label: "包含" },
          { value: "starts-with", label: "开头为" },
          { value: "matches", label: "正则匹配" },
        ],
        description: "匹配方式。",
      },
      {
        name: "value",
        label: "比较值",
        type: "text",
        description: "除 exists 外的比较值。",
      },
    ],
    branches: [
      { name: "onTrue", label: "满足条件", description: "条件成立时执行。" },
      {
        name: "onFalse",
        label: "不满足条件",
        description: "条件不成立时执行。",
      },
    ],
  },
  {
    type: "render-text",
    version: 1,
    name: "渲染文本",
    description: "使用 Context 内容渲染文本模板。",
    category: "data",
    inputs: [],
    outputs: [
      {
        name: "text",
        label: "渲染文本",
        type: "string",
        description: "模板渲染后的文本。",
      },
    ],
    config: [
      {
        name: "template",
        label: "文本模板",
        type: "template",
        required: true,
        description: "输入固定文本，并从编辑器插入允许的 Context 内容。",
      },
    ],
  },
  {
    type: "load-context",
    version: 1,
    name: "加载聊天上下文",
    description: "读取当前聊天双窗口内、触发消息之前的归档原文。",
    category: "context",
    inputs: noInputs,
    outputs: [
      {
        name: "messages",
        label: "消息列表",
        type: "messages",
        description: "双窗口内、当前消息之前的上下文原文。",
      },
      {
        name: "count",
        label: "消息数量",
        type: "number",
        description: "实际加载数量。",
      },
      {
        name: "participants",
        label: "成员映射",
        type: "json",
        description: "仅包含当前上下文和当前消息中已出现成员的身份映射。",
      },
    ],
    config: [],
  },
  {
    type: "transcribe-audio",
    version: 1,
    name: "语音转写",
    description:
      "用所选语音识别服务识别当前消息的单个语音附件（可开启润色），结果注入下游 AI 的当前消息。没有语音时直接继续。",
    category: "context",
    inputs: noInputs,
    outputs: [
      {
        name: "text",
        label: "转写文本",
        type: "string",
        description: "识别成功时的润色文本；没有语音或未识别时为空。",
      },
      {
        name: "status",
        label: "转写状态",
        type: "string",
        description: "succeeded、not-applicable、no-speech 或 unsupported。",
      },
    ],
    config: [
      {
        name: "asrProviderId",
        label: "语音识别服务",
        type: "select",
        required: true,
        description:
          "在“AI 服务 → 语音识别”中添加的服务；发布前必须选择已启用的服务。",
      },
    ],
    branches: [
      {
        name: "onSuccess",
        label: "继续",
        description: "识别成功，或消息没有语音。",
      },
      {
        name: "onNoSpeech",
        label: "无语音",
        description: "语音中没有可识别内容；未连接时以跳过结束。",
      },
      {
        name: "onUnsupported",
        label: "不支持",
        description: "消息含多个音频附件；未连接时以跳过结束。",
      },
      { name: "onFailure", label: "失败", description: "识别失败。" },
    ],
  },
  {
    type: "ai-chat",
    version: 1,
    name: "AI 对话",
    description: "使用 Provider Route 调用 AI。",
    category: "ai",
    inputs: [
      {
        name: "messages",
        label: "聊天上下文",
        type: "messages",
        description: "可连接加载上下文输出。",
      },
      {
        name: "prompt",
        label: "提示词",
        type: "string",
        required: true,
        description: "用户提示词。",
      },
    ],
    outputs: [
      {
        name: "meme",
        label: "已选表情",
        type: "meme",
        description: "模型选择的可选表情，必须与本节点文字一起连接发送节点。",
      },
      {
        name: "generatedImage",
        label: "回复附件",
        type: "generatedImage",
        description:
          "已校验并保存的可选附件，与本节点文字一起连接一个发送节点。",
      },
      {
        name: "text",
        label: "文本输出",
        type: "string",
        description: "AI 文本回复。",
      },
      {
        name: "json",
        label: "JSON 输出",
        type: "json",
        description: "JSON 模式下的结构化输出。",
      },
    ],
    config: [
      {
        name: "allowMemes",
        label: "允许使用表情包",
        type: "boolean",
        visibleWhen: { field: "outputFormat", equals: "text" },
        description: "可额外选择一张全局表情库中的表情，仍保留文字回复。",
      },
      {
        name: "providerRouteId",
        label: "Provider 路由",
        type: "select",
        required: true,
        description: "要使用的 AI 路由。",
      },
      {
        name: "systemPrompt",
        label: "System Prompt",
        type: "text",
        description: "受保护的系统提示词。",
      },
      {
        name: "promptTemplate",
        label: "提示词",
        type: "text",
        required: true,
        description: "发送给 AI 的任务提示词。",
      },
      {
        name: "includeLoadedContext",
        label: "包含已加载聊天上下文",
        type: "boolean",
        description:
          "开启时附带格式化聊天历史和成员标签；串联的后续 AI 可关闭，只处理上游输入。",
      },
      {
        name: "outputFormat",
        label: "输出格式",
        type: "select",
        options: [
          { value: "text", label: "文本" },
          { value: "json", label: "JSON" },
        ],
        description: "文本或 JSON。",
      },
      {
        name: "webSearch",
        label: "联网搜索",
        type: "select",
        options: [
          { value: "disabled", label: "关闭" },
          { value: "auto", label: "开启" },
        ],
        description:
          "允许模型按需联网搜索，不保证每次回答都搜索；不控制 MCP 等独立工具的联网。",
      },
      {
        name: "webSearchSources",
        label: "搜索来源展示",
        type: "select",
        description:
          "通过模型指引完整、精简或隐藏附带来源；不影响用户索要或任务必需的链接。隐藏不保证绝对不出现引用，程序不删除回答中的 URL。",
        options: [
          { value: "full", label: "完整来源" },
          { value: "compact", label: "精简来源" },
          { value: "hidden", label: "隐藏来源" },
        ],
      },
    ],
    branches: [
      { name: "onSuccess", label: "成功", description: "AI 调用成功。" },
      { name: "onFailure", label: "失败", description: "AI 调用失败。" },
    ],
  },
  {
    type: "reply",
    version: 1,
    name: "发送回复",
    description: "向当前聊天发送文本消息。",
    category: "message",
    inputs: [
      {
        name: "meme",
        label: "可选表情",
        type: "meme",
        description: "连接同一 AI 节点的已选表情输出。",
      },
      {
        name: "generatedImage",
        label: "回复附件",
        type: "generatedImage",
        description: "连接同一 AI 节点的回复附件输出；支持附件单独回复。",
      },
      {
        name: "text",
        label: "消息文本",
        type: "string",
        required: true,
        description: "要发送的文本。",
      },
    ],
    outputs: [
      {
        name: "delivery",
        label: "投递结果",
        type: "delivery",
        description: "发送状态和 Provider Message ID。",
      },
    ],
    config: [
      {
        name: "replyToSourceMessage",
        label: "回复原消息",
        type: "boolean",
        description: "是否设置原消息引用。",
      },
    ],
    branches: [
      { name: "onSuccess", label: "成功", description: "发送成功。" },
      { name: "onFailure", label: "失败", description: "发送失败。" },
    ],
  },
  {
    type: "log",
    version: 1,
    name: "日志记录",
    description: "记录脱敏执行摘要。",
    category: "observe",
    inputs: [
      {
        name: "message",
        label: "日志内容",
        type: "string",
        description: "日志摘要。",
      },
    ],
    outputs: [],
    config: [
      {
        name: "message",
        label: "日志内容",
        type: "text",
        required: true,
        description: "日志消息。",
      },
    ],
  },
  {
    type: "end",
    version: 1,
    name: "结束",
    description: "结束工作流。",
    category: "control",
    inputs: [],
    outputs: [],
    config: [
      {
        name: "result",
        label: "结果",
        type: "select",
        description: "成功或跳过。",
      },
    ],
  },
];

export function listActionBlockDefinitions(): readonly ActionBlockDefinition[] {
  return actionBlockDefinitions;
}
