---
'@mastra/core': patch
---

Fixed `cloneWorkflow` dropping `serializedStepGraph`, registered `steps`, and workflow metadata so cloned workflows report accurate step counts and preserve nested workflow run history across restarts. ([#34250](https://github.com/mastra-ai/mastra/issues/34250))
