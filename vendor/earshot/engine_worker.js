// The model worker: runs the speech and voice models off the page's thread, so the page stays smooth while they work.
import { ModelHost } from "./host.js";
import { serve } from "./rpc.js";
serve(self, new ModelHost());
