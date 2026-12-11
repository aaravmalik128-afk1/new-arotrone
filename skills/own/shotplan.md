# Shot-by-shot video planning (own notes, based on the workflow described in a public reel caption; not copied)
Use this before making a longer video with make_video / style_video.
1. Character sheet first: write one fixed description (face, clothes, colors, art style). Paste the same text into every shot prompt so the hero looks the same in each shot.
2. Script in short shots: about 2 seconds each. Eight scenes max per make_video call, so group 2-second beats into scenes of 4 to 8 seconds, or make several videos.
3. For each shot write: shot number, seconds, camera move (static, slow zoom in, pan left/right, tilt), the FLUX prompt (character sheet text + action + background), caption text.
4. Keep a plan table in the reply so a single shot can be redone: if one shot looks wrong, rerun only that shot's prompt, not the whole plan.
5. Render one shot first as a test, check it, then do the rest. Do not use paid video models; FLUX stills with motion (make_video move/zoom items) is the free route.
