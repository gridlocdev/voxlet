# Features

What Voxlet does today, the way you'd name it. Each section has browser scenarios in `e2e/` that check it.

## Recording

Press **⌘N** or the red button to record from the microphone, and again to stop. The toolbar shows the time and the input level while it records; **⇧⌘P** pauses. A recording is saved as an Opus WebM file (MP4 in Safari) with a small `.json` file beside it, named by its date, time and title. Recordings shorter than half a second are dropped.

## The memo list

Every memo in the folder, newest first, with its title, date, length and waveform. **↓** and **↑** move the selection. Memos added by another app or device show up within 15 seconds, or when the window comes back to the front.

## Playback

The selected memo loads into the player. **Space** plays and pauses, **←** and **→** skip 15 seconds, and **[** and **]** change the speed from 0.5× to 2×. The waveform is the scrubber.

## Command menu and shortcuts

**⌘K** finds and runs any command by name. **⌘/** shows every shortcut. **⌘,** opens Settings: the theme, the microphone and its processing.

## Desktop app

The desktop app keeps memos in a folder you choose (Documents/Voxlet by default) and asks macOS for the microphone the first time you record.
