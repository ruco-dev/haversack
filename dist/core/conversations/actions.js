/** Builds the actions on top of a store. */
export function conversationActions(store) {
    return {
        async status() {
            return { ok: true, ...(await store.stats()) };
        },
        async backup(file) {
            const result = await store.backupTo(file);
            return result.ok ? { ok: true, file } : { ok: false, message: result.error.message };
        },
        async export() {
            const conversations = [];
            for await (const conversation of store.exportAll()) {
                conversations.push(conversation);
            }
            return { ok: true, conversations };
        },
        async preview(id) {
            const found = await store.get(id, { limit: 1 });
            if (!found.ok) {
                return { ok: false, message: found.error.message };
            }
            const siblings = (await store.list(found.value.app)).filter((part) => part.sourceId === found.value.sourceId);
            return {
                ok: true,
                id,
                title: found.value.title,
                app: found.value.app,
                parts: siblings.length,
                messages: siblings.reduce((sum, part) => sum + part.messages, 0),
            };
        },
        async remove(id) {
            const result = await store.remove(id);
            return result.ok
                ? { ok: true, removed: result.value }
                : { ok: false, message: result.error.message };
        },
    };
}
//# sourceMappingURL=actions.js.map