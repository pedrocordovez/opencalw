import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discordPlugin } from "../../../extensions/discord/src/channel.js";
import { feishuPlugin } from "../../../extensions/feishu/src/channel.js";
import { telegramPlugin } from "../../../extensions/telegram/src/channel.js";
import { setActivePluginRegistry } from "../../plugins/runtime.js";
import { createTestRegistry } from "../../test-utils/channel-plugins.js";
import { resolveBoundConversationTarget } from "./conversation-delivery.js";
import type { SessionBindingRecord } from "./session-binding-service.js";

function createBinding(overrides?: Partial<SessionBindingRecord>): SessionBindingRecord {
  return {
    bindingId: "binding-1",
    targetSessionKey: "agent:codex:acp:session-1",
    targetKind: "session",
    conversation: {
      channel: "discord",
      accountId: "default",
      conversationId: "thread-1",
      parentConversationId: "parent-1",
    },
    status: "active",
    boundAt: Date.now(),
    metadata: {
      boundBy: "system",
      agentId: "codex",
    },
    ...overrides,
  };
}

describe("resolveBoundConversationTarget", () => {
  beforeEach(() => {
    setActivePluginRegistry(
      createTestRegistry([
        { pluginId: "discord", source: "test", plugin: discordPlugin },
        { pluginId: "telegram", source: "test", plugin: telegramPlugin },
        { pluginId: "feishu", source: "test", plugin: feishuPlugin },
      ]),
    );
  });

  afterEach(() => {
    setActivePluginRegistry(createTestRegistry([]));
  });

  it("uses Discord binding metadata for DM delivery", () => {
    const target = resolveBoundConversationTarget(
      createBinding({
        conversation: {
          channel: "discord",
          accountId: "default",
          conversationId: "6098642967",
        },
        metadata: {
          deliveryTo: "user:6098642967",
        },
      }),
    );

    expect(target).toMatchObject({
      to: "user:6098642967",
    });
    expect(target.threadId).toBeUndefined();
  });

  it("addresses Discord threads directly as channels", () => {
    expect(
      resolveBoundConversationTarget(
        createBinding({
          conversation: {
            channel: "discord",
            accountId: "default",
            conversationId: "requester-thread",
            parentConversationId: "parent-channel",
          },
        }),
      ),
    ).toEqual({
      to: "channel:requester-thread",
    });
  });

  it("reconstructs Telegram topic delivery targets from canonical conversation ids", () => {
    expect(
      resolveBoundConversationTarget(
        createBinding({
          conversation: {
            channel: "telegram",
            accountId: "default",
            conversationId: "-1003342490704:topic:2",
            parentConversationId: "-1003342490704",
          },
        }),
      ),
    ).toEqual({
      to: "telegram:-1003342490704",
      threadId: "2",
    });
  });

  it("prefers Feishu binding metadata when reverse delivery needs stored targets", () => {
    expect(
      resolveBoundConversationTarget(
        createBinding({
          conversation: {
            channel: "feishu",
            accountId: "default",
            conversationId: "chat-1:topic:topic-1:sender:ou_sender_1",
            parentConversationId: "chat-1",
          },
          metadata: {
            deliveryTo: "feishu:chat:chat-1",
            deliveryThreadId: "topic-1",
          },
        }),
      ),
    ).toEqual({
      to: "feishu:chat:chat-1",
      threadId: "topic-1",
    });
  });
});
