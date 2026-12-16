variable "aws_region" {
  type    = string
  default = "eu-west-2"
  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "This environment is pinned to eu-west-2 for data residency."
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
  description = "Env var name -> Secrets Manager ARN (in eu-west-2)."
  type        = map(string)
  default     = {}
}

variable "environment" {
  type    = map(string)
  default = {}
}
