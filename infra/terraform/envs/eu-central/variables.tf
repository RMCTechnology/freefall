variable "aws_region" {
  type    = string
  default = "eu-central-1"
  validation {
    condition     = var.aws_region == "eu-central-1"
    error_message = "This environment is pinned to eu-central-1 for data residency."
  }
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "certificate_arn" {
  type = string
}

variable "image" {
  type = string
}

variable "desired_count" {
  type    = number
  default = 1
}

variable "secret_arns" {
  description = "Env var name -> Secrets Manager ARN (in eu-central-1)."
  type        = map(string)
  default     = {}
}

variable "environment" {
  type    = map(string)
  default = {}
}
