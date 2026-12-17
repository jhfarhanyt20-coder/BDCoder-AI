"use strict"
/** The todowrite tool (task list shown under the chat). */

const todowrite = {
  name: "todowrite",
  description:
    "Create/update the task list for every task that changes files or runs commands, even a small one (two steps are enough). Send the WHOLE list every time. Statuses: pending, in_progress, completed. Skip it only for a plain question or a single read.",
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            content: { type: "string" },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  },
  perm: () => ({ tool: "todowrite", subject: "" }),
  paths: () => [],
  async run(a, c) {
    c.session.todos = a.todos
    c.emit({ type: "todo.update", todos: a.todos })
    return `Todo list updated (${a.todos.filter((t) => t.status === "completed").length}/${a.todos.length} done)`
  },
}

module.exports = { todowrite }
