# Preview notes

[Back to the README](../README.md)

The README images show a real Pi 1.11.0 session with Lune Core, Core Theme, Dock, Subagent and the
other Lune packages. The main agent starts two real subagent sessions. They read files of a small
sample project with Pi's tools, report back and appear in the Dock and in the `/agents` inspector.
The settings image is the Auto tiers menu.

Only the model is scripted. A server on the same computer returns prepared replies without calling a
model service. The scout's last reply waits while the pictures are taken, so that a running agent
stands beside a finished reviewer. The tasks are examples, not benchmarks of quality or time. The
models in the tiers are names of the local server, not recommendations, and the pictures do not show
automatic classification.

The session has its own temporary settings, agent definitions and sessions, and a sample Git
repository. It loads no personal extensions or credentials. The pictures are not screenshots of a
terminal application: Pi's recorded terminal output is drawn by xterm.js in a headless browser. The
[picture guide](https://github.com/Nouvelle-Lune/lune-pi/blob/main/docs/previews/README.md)
describes the steps.
