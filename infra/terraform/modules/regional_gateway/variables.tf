variable "name" {
  description = "Resource name prefix, e.g. freefall-uk."
  type        = string
}

variable "freefall_region" {
  description = "Data-residency region the gateway serves (FREEFALL_REGION): uk | eu | tr | us."
  type        = string
  validation {
    condition     = contains(["uk", "eu", "tr", "us"], var.freefall_region)
    error_message = "freefall_region must be one of uk, eu, tr, us."
  }
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  description = "Subnets for the load balancer (at least two AZs)."
  type        = list(string)
}

variable "private_subnet_ids" {
  description = "Subnets for the tasks and EFS mount targets."
  type        = list(string)
}

variable "certificate_arn" {
  description = "ACM certificate (same region) for the gateway hostname."
  type        = string
}

variable "image" {
  description = "Gateway container image, pinned by tag or digest, from a registry in the same jurisdiction."
  type        = string
}

variable "cpu" {
  type    = number
  default = 1024
}

variable "memory" {
  type    = number
  default = 2048
}

variable "desired_count" {
  description = "Tasks. Resume state is per-process, so keep 1 unless clients are routed stickily (see docs/DEPLOYMENT.md)."
  type        = number
  default     = 1
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "secret_arns" {
  description = "Secrets Manager ARNs (same region) mapped to the environment variable they populate, e.g. { FREEFALL_JWT_HS256_SECRET = \"arn:...\" }. Values are never stored in Terraform."
  type        = map(string)
  default     = {}
}

variable "environment" {
  description = "Extra non-secret environment variables for the gateway."
  type        = map(string)
  default     = {}
}

variable "ingress_cidrs" {
  description = "CIDR blocks allowed to reach the load balancer on 443."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "tags" {
  type    = map(string)
  default = {}
}
