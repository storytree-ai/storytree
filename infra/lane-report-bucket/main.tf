terraform {
  required_version = ">= 1.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
  backend "gcs" {
    prefix = "lane-report-bucket-0.3"
  }
}

variable "project_id" {
  type        = string
  description = "The cloud project's id, given each run: -var or TF_VAR_project_id."
}

variable "region" {
  type        = string
  default     = "AUSTRALIA-SOUTHEAST1"
  description = "The bucket's one region."
}

variable "expire_days" {
  type        = number
  default     = 30
  description = "Days after upload at which a lane report is deleted (ADR-1628 D3). The Mint box copies each report into the library before then."
}

variable "monthly_budget_aud" {
  type        = number
  default     = 5
  description = "The bucket's monthly cost, in Australian dollars, past which the owner is warned."
}

provider "google" {
  project               = var.project_id
  billing_project       = var.project_id
  user_project_override = true
}

data "google_project" "this" {}

resource "google_storage_bucket" "lane_reports" {
  name          = "${var.project_id}-lane-reports"
  location      = var.region
  storage_class = "STANDARD"

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  labels = {
    storytree-use = "lane-reports"
  }

  versioning {
    enabled = false
  }

  soft_delete_policy {
    retention_duration_seconds = 0
  }

  lifecycle_rule {
    condition {
      age = var.expire_days
    }
    action {
      type = "Delete"
    }
  }

  lifecycle_rule {
    condition {
      age = 1
    }
    action {
      type = "AbortIncompleteMultipartUpload"
    }
  }
}

resource "google_service_account" "lane_report_writer" {
  account_id   = "storytree-lane-report-writer"
  display_name = "storytree 0.3 cloud lanes: add lane reports, nothing else"
  description  = "Its key sits in the cloud environment, where anyone using it can read it, so it can only create objects in the lane-report bucket (ADR-1628 D4)."
}

resource "google_storage_bucket_iam_member" "lane_report_writer" {
  bucket = google_storage_bucket.lane_reports.name
  role   = "roles/storage.objectCreator"
  member = "serviceAccount:${google_service_account.lane_report_writer.email}"
}

resource "google_service_account" "lane_report_reader" {
  account_id   = "storytree-lane-report-reader"
  display_name = "storytree 0.3 Mint box: read lane reports, nothing else"
  description  = "The collector's account: it lists and reads objects in the lane-report bucket alone. The box's other accounts do not reach this bucket."
}

resource "google_storage_bucket_iam_member" "lane_report_reader" {
  bucket = google_storage_bucket.lane_reports.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.lane_report_reader.email}"
}

resource "google_project_service" "budgets" {
  service            = "billingbudgets.googleapis.com"
  disable_on_destroy = false
}

resource "google_billing_budget" "lane_reports" {
  billing_account = data.google_project.this.billing_account
  display_name    = "storytree lane-report bucket, ${var.monthly_budget_aud} AUD a month"

  budget_filter {
    projects = ["projects/${data.google_project.this.number}"]
    labels = {
      storytree-use = "lane-reports"
    }
    calendar_period = "MONTH"
  }

  amount {
    specified_amount {
      currency_code = "AUD"
      units         = tostring(var.monthly_budget_aud)
    }
  }

  threshold_rules {
    threshold_percent = 0.5
  }
  threshold_rules {
    threshold_percent = 1.0
  }

  depends_on = [google_project_service.budgets]
}

output "LANE_REPORT_BUCKET" {
  value       = google_storage_bucket.lane_reports.name
  description = "The bucket's name: the value of STORYTREE_LANE_REPORT_BUCKET."
}

output "LANE_REPORT_WRITER_ACCOUNT" {
  value       = google_service_account.lane_report_writer.email
  description = "The account whose key goes to the cloud environment."
}

output "LANE_REPORT_READER_ACCOUNT" {
  value       = google_service_account.lane_report_reader.email
  description = "The account whose key stays on the Mint box."
}
