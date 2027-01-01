---
title: Storybook
description: Turn Storybook stories, with their play functions, into MotionPR scenarios without writing them.
---

# Storybook

Since `0.9.0-alpha`. A story is already a page with one component in one state, and its `play`
function is already a script of real interactions. MotionPR can make a scenario of each:

```bash
npx storybook build --quiet
npx http-server storybook-static -p 6006 --silent &
npx motionpr record http://localhost:6006 --storybook -o motionpr.config.ts
```

A Storybook that is running in development (`storybook dev`) works the same way; a built one
renders faster and the same every time, which suits CI.

`record --storybook` reads the Storybook's index (`index.json`), opens every story, lets its
`play` function finish and writes a scenario for each story in which something moved:

```ts
{
  id: "components-menu--opens",
  name: "Components/Menu › Opens",
  path: "/iframe.html?id=components-menu--opens&viewMode=story",
  steps: [
    { type: "waitForStory" },
    { type: "waitForAnimations" },
    { type: "capture", label: "story" },
  ],
},
```

- Stories in which nothing moves are left out and counted; `--still` keeps them (for their
  screenshots).
- `--story <id>` takes ids or titles, with `*` globs: `--story "components-menu--*"`.
- A story that does not render, or whose `play` function throws, is named with Storybook's error
  and left out.
- With a config, its browser settings, adapters and `webServer` apply, and paths are relative to
  its `baseURL`.

Run it again when stories are added. Scenario ids are the stories' ids, so captures keep matching
their baselines.

## The `waitForStory` step

`{ type: "waitForStory", timeout: 30000 }` waits until Storybook has rendered the page's story and
run its `play` function. It fails the scenario, with Storybook's message, when the story does not
exist, when it or its `play` function throws, when it does not finish within `timeout`, and when
the page is not a Storybook story at all. Stories opened by hand-written scenarios can use it too.

Motion that the `play` function starts is in the checkpoint that follows. The first motion is
`t = 0`; when the function clicks a second time, the start of that motion is part of what is
compared. Start times vary by a frame or so between runs, as they do for any live input.

## Limitations

- Tested with Storybook 11, with the HTML and Vite framework. Older versions that serve an
  `index.json` or `stories.json` are read too, but are not covered by tests.
- All stories run in the config's first viewport while they are imported. The scenarios run in
  every viewport, like any other.
- Storybook's own loading indicator is not recorded. Motion of decorators and addons inside the
  preview is, when it is on the page with the story.
- Globals and args other than the story's own (a theme from the toolbar) need a scenario of their
  own: add `&globals=theme:dark` to its `path`.
