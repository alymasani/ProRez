import type { AtsProvider } from "../types";
import { ashbyAdapter } from "./providers/ashby";
import { genericAdapter } from "./providers/generic";
import { greenhouseAdapter } from "./providers/greenhouse";
import { leverAdapter } from "./providers/lever";
import { smartRecruitersAdapter } from "./providers/smartrecruiters";
import { workdayAdapter } from "./providers/workday";
import { bambooHrAdapter } from "./providers/bamboohr";
import { taleoAdapter } from "./providers/taleo";
import { successFactorsAdapter } from "./providers/successfactors";
import { avatureAdapter } from "./providers/avature";
import { icimsAdapter } from "./providers/icims";
import type { AtsAdapter } from "./types";

export const ATS_ADAPTERS: Record<AtsProvider, AtsAdapter> = {
  greenhouse: greenhouseAdapter,
  lever: leverAdapter,
  ashby: ashbyAdapter,
  smartrecruiters: smartRecruitersAdapter,
  workday: workdayAdapter,
  company_site: genericAdapter,
  bamboohr: bambooHrAdapter,
  taleo: taleoAdapter,
  successfactors: successFactorsAdapter,
  avature: avatureAdapter,
  icims: icimsAdapter,
};
