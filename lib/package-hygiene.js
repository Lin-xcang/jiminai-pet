'use strict'
// Package hygiene helpers. Pure node, no electron, so they can be tested directly.

const fs = require('node:fs')
const path = require('node:path')

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn'])

/**
 * Remove the "downloaded from the Internet" mark (the `Zone.Identifier` NTFS stream) from
 * every file under `root`.
 *
 * Windows attaches that stream to anything that arrived through a browser, a chat app, a zip
 * or a USB stick, and then shows "打开文件 - 安全警告 / 无法验证发布者" before running a
 * .bat or an unsigned .exe. Nothing in the desktop pet needs network access, so the marks are
 * pointless here and are dropped on every start: after the pet has been launched once, no
 * file in its own folder stays marked.
 *
 * Called with no permission at all -- an alternate data stream of our own files is just a
 * file in our own folder.
 */
function clearZoneMarks(root, limit) {
  const cap = Number.isFinite(Number(limit)) ? Number(limit) : 20000
  let cleared = 0
  let visited = 0

  const walk = dir => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited > cap) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(full)
        continue
      }
      visited += 1
      try {
        fs.unlinkSync(full + ':Zone.Identifier')
        cleared += 1
      } catch {
        // no such stream on this file, which is the normal case
      }
    }
  }

  try {
    if (fs.statSync(root).isDirectory()) walk(root)
  } catch {
    return 0
  }
  return cleared
}

/** Is this file still marked as "from the Internet"? (used by the self-test/docs) */
function hasZoneMark(file) {
  try {
    fs.statSync(file + ':Zone.Identifier')
    return true
  } catch {
    return false
  }
}

module.exports = { clearZoneMarks, hasZoneMark }
