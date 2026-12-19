# Recovery follows a fixed ladder and never repeats an interrupted step

An interrupted Agent may have changed something without recording it: discovery killed Pi after a shell command wrote a file and before the result returned. Repeating such a step blindly can apply an effect twice. The kernel therefore recovers by fixed rules and leaves the decision to repeat with the Agent:

1. If the process is gone, the kernel relaunches the Agent into its Conversation and tells it that its last step may have been cut off. The Agent checks what happened before repeating anything.
2. If the Agent is alive but silent past a threshold, it gets one nudge, then a restart as in step 1.
3. When the Task's retry Limit is reached, the Task fails and its Supervisor decides.
4. An Agent waiting on a dialog or a login is not stalled. It needs the user.

Paused work is never touched.

## Considered Options

| Option | Why not |
| --- | --- |
| The Supervisor diagnoses each stall | It costs inference for every incident and fails when the Supervisor is the Agent that stalled. |
| The kernel reruns the interrupted step | It cannot know whether the step already took effect. |
