// Auto-generated from configs/expertslate.yaml — do not edit
// Regenerate with: python3 factory.py create --vertical expertslate

import type { BaseListing } from "./base-listing";

export interface ExpertslateListing extends BaseListing {
  specialty_area?: "Medical/Healthcare" | "Engineering" | "Accounting/Finance" | "Construction" | "Forensics" | "IT/Cybersecurity" | "Accident Reconstruction" | "Economics" | "Real Estate/Appraisal" | "Intellectual Property" | "Psychology/Psychiatry" | "Other";
  years_experience?: number;
  advanced_degree?: boolean;
  professional_certifications?: Array<"Board Certified (Medical)" | "Licensed PE (Engineering)" | "CPA" | "CFE (Fraud Examiner)" | "Licensed Appraiser" | "Forensic Certification" | "Other License" | "None Listed">;
  prior_testimony_count?: "1-5 cases" | "6-20 cases" | "21-50 cases" | "50+ cases" | "Not disclosed";
  publications_count?: "1-5 publications" | "6-20 publications" | "20+ publications" | "None listed";
  teaching_experience?: boolean;
  professional_memberships?: Array<"SEAK (Expert Witness Training)" | "AAFS (Forensic Sciences)" | "NAFE (Forensic Engineers)" | "Medical Society/Board" | "AICPA/State CPA Society" | "Trial Expert Association" | "Other Professional Body" | "None Listed">;
  cv_url?: string;
  hourly_rate_disclosed?: boolean;
}
