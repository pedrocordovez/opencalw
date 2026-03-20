import { describe, expect, it } from "vitest";
import { canonicalizeConversationContext } from "./conversation-canonical.js";

describe("canonicalizeConversationContext", () => {
  it("builds canonical Telegram topic conversations", () => {
    expect(
      canonicalizeConversationContext({
        channel: "telegram",
        threadId: "2",
        targets: ["telegram:-1003342490704"],
      }),
    ).toEqual({
      conversationId: "-1003342490704:topic:2",
      parentConversationId: "-1003342490704",
      currentBindingEligible: true,
      chatType: "group",
    });
  });

  it("keeps Telegram DMs eligible for current binding without a topic", () => {
    expect(
      canonicalizeConversationContext({
        channel: "telegram",
        targets: ["telegram:6098642967"],
      }),
    ).toEqual({
      conversationId: "6098642967",
      parentConversationId: "6098642967",
      currentBindingEligible: true,
      chatType: "direct",
    });
  });

  it("fails closed for Telegram groups without a topic surface", () => {
    expect(
      canonicalizeConversationContext({
        channel: "telegram",
        targets: ["telegram:-1003342490704"],
      }),
    ).toEqual({
      conversationId: "-1003342490704",
      parentConversationId: "-1003342490704",
      currentBindingEligible: false,
      chatType: "group",
    });
  });

  it("resolves Discord thread parents from the current request context", () => {
    expect(
      canonicalizeConversationContext({
        channel: "discord",
        threadId: "requester-thread",
        threadParentId: "parent-channel",
        targets: ["channel:parent-channel"],
      }),
    ).toEqual({
      conversationId: "requester-thread",
      parentConversationId: "parent-channel",
      currentBindingEligible: true,
      chatType: "channel",
    });
  });

  it("preserves Discord DM direct-binding identifiers", () => {
    expect(
      canonicalizeConversationContext({
        channel: "discord",
        targets: ["user:1177378744822943744"],
      }),
    ).toEqual({
      conversationId: "user:1177378744822943744",
      currentBindingEligible: true,
      chatType: "direct",
    });
  });

  it("keeps Feishu DMs eligible for current binding", () => {
    expect(
      canonicalizeConversationContext({
        channel: "feishu",
        targets: ["feishu:user:ou_sender_1"],
      }),
    ).toEqual({
      conversationId: "ou_sender_1",
      currentBindingEligible: true,
      chatType: "direct",
    });
  });
});
