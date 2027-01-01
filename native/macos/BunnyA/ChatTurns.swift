import SwiftUI

/// One of several answers to the same question.
struct AnswerVersion: Codable {
    var text: String
    var meta: String
    var thinking: String
    var attachments: [String]
    var note: String?
    var usedPrivateNotes: Bool?
    var notesUsed: [NoteReference]?
    var canPromoteToMission: Bool
}

extension ChatMessage {
    var version: AnswerVersion {
        get { AnswerVersion(text: text, meta: meta, thinking: thinking, attachments: attachments, note: note, usedPrivateNotes: usedPrivateNotes, notesUsed: notesUsed, canPromoteToMission: canPromoteToMission) }
        set {
            text = newValue.text; meta = newValue.meta; thinking = newValue.thinking; attachments = newValue.attachments
            note = newValue.note; usedPrivateNotes = newValue.usedPrivateNotes; notesUsed = newValue.notesUsed; canPromoteToMission = newValue.canPromoteToMission
        }
    }
    /// An answer in words, not a card of work, research or models.
    var isPlainAnswer: Bool {
        !isUser && [.ask, .plan].contains(mode) && linkedMissionId == nil && linkedSkyDiveId == nil && linkedGoalId == nil && linkedResearchId == nil
            && showsModels == nil && showsSecurity == nil && automation == nil
    }
}

extension AppStore {
    // MARK: Another answer

    func canAskAgain(_ message: ChatMessage) -> Bool {
        connected && !chatSending && message.isPlainAnswer && !message.isStreaming && chatMessages.last?.id == message.id
            && chatMessages.count > 1 && chatMessages[chatMessages.count - 2].isUser
    }

    /// Asks the last question once more. The earlier answer stays and can be brought back.
    func askAgain() async {
        guard let old = chatMessages.last, canAskAgain(old) else { return }
        let question = chatMessages[chatMessages.count - 2], chat = currentChatId
        let kept = old.versions ?? [old.version]
        chatMessages.removeLast()
        earlierAnswers = kept
        await sendChat(prompt: question.text, as: old.mode, original: question)
        earlierAnswers = nil
        guard chat == currentChatId, let asked = chatMessages.firstIndex(where: { $0.id == question.id }) else { return }
        if let new = chatMessages.last, new.isPlainAnswer, !new.text.isEmpty, chatMessages.count == asked + 2 {
            chatMessages[asked + 1].versions = kept + [new.version]
            chatMessages[asked + 1].shownVersion = kept.count
        } else {
            // Stopped before the first word, or it became something else: the earlier answer is still the answer.
            if let new = chatMessages.last, new.isPlainAnswer, new.text.isEmpty { chatMessages.removeLast() }
            chatMessages.insert(old, at: asked + 1)
        }
        _ = saveCurrentChat()
    }

    func showAnswer(_ step: Int, of message: ChatMessage) {
        guard !chatSending, let at = chatMessages.firstIndex(where: { $0.id == message.id }), let all = message.versions else { return }
        let next = (message.shownVersion ?? all.count - 1) + step
        guard all.indices.contains(next) else { return }
        chatMessages[at].version = all[next]
        chatMessages[at].shownVersion = next
    }

    // MARK: Editing a question

    func canEdit(_ message: ChatMessage) -> Bool {
        message.isUser && [.auto, .ask, .plan].contains(message.mode) && !chatSending && chatDraft.isEmpty && editingMessageId == nil
    }

    func beginEdit(_ message: ChatMessage) {
        guard canEdit(message) else { return }
        editingMessageId = message.id
        chatDraft = message.text
        composerAttachments = message.attachments
        focusDraft = true
    }

    func cancelEdit() {
        editingMessageId = nil
        chatDraft = ""
        composerAttachments = []
    }

    /// Goes on from the edited question in a copy of the chat. The chat as it was stays in the list.
    func sendEdit(_ text: String) async {
        guard let id = editingMessageId, let at = chatMessages.firstIndex(where: { $0.id == id }), !chatSending, connected else { return }
        let files = composerAttachments, turn = chatMessages[at].turnContext, draft = text
        editingMessageId = nil
        chatDraft = ""
        composerAttachments = []
        guard saveCurrentChat() else {
            editingMessageId = id; chatDraft = draft; composerAttachments = files
            return
        }
        goOnInCopy(upTo: at)
        composerAttachments = files
        if let turn {
            composerProjectId = turn.projectId
            // The same words must not leave this Mac because the switch was changed since.
            if turn.localOnly { localOnly = true }
        }
        savedChats = ChatArchive.list()
        await sendChat(prompt: text)
    }
}
