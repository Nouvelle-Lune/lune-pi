#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const args = process.argv.slice(2);
let base = process.cwd();
let maxDepth = Number.POSITIVE_INFINITY;
let fullPath = false;
let pattern;
for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
        pattern = args[++index];
    } else if (arg === "--base-directory") {
        base = args[++index];
    } else if (arg === "--max-depth") {
        maxDepth = Number(args[++index]);
    } else if (arg === "--full-path") {
        fullPath = true;
    } else if (arg === "--max-results" || arg === "--type" || arg === "--exclude") {
        index += 1;
    } else if (!arg.startsWith("--")) {
        pattern = arg;
    }
}

const matcher = pattern ? new RegExp(pattern, "i") : undefined;
const results = [];

function walk(directory, depth) {
    let entries;
    try {
        entries = readdirSync(directory, { withFileTypes: true });
    } catch {
        return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
        if (entry.name === ".git") continue;
        const absolute = join(directory, entry.name);
        const isDirectory = entry.isDirectory();
        const relativePath = relative(base, absolute).split(sep).join("/");
        const path = isDirectory ? `${relativePath}/` : relativePath;
        if (!matcher || matcher.test(fullPath ? path : entry.name)) results.push(path);
        if (isDirectory && depth < maxDepth) walk(absolute, depth + 1);
    }
}

walk(base, 0);
if (results.length > 0) process.stdout.write(`${results.join("\n")}\n`);
