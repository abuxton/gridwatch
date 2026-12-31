// Reads the Claude desktop app's cache off GridWatch's main process. Decoding allocates far more
// than it returns, and a worker's memory goes back to the OS when it exits.

import { parentPort } from 'node:worker_threads'
import { readCachedMessages, readProjects } from './claude-desktop'

void Promise.all([readCachedMessages(), readProjects()]).then(([messages, projects]) => {
  parentPort?.postMessage({ messages, projects })
})
