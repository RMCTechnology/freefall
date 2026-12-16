# EU (Frankfurt) deployment. Single region, no replication (see ../../README.md).
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
  # Configure with: terraform init -backend-config=... (bucket in eu-central-1).
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region
}

module "gateway" {
  source = "../../modules/regional_gateway"

  name               = "freefall-eu-central"
  freefall_region    = "eu"
  vpc_id             = var.vpc_id
  public_subnet_ids  = var.public_subnet_ids
  private_subnet_ids = var.private_subnet_ids
  certificate_arn    = var.certificate_arn
  image              = var.image
  desired_count      = var.desired_count
  secret_arns        = var.secret_arns
  environment        = var.environment
  tags               = { Environment = "eu-central" }
}

output "load_balancer_dns_name" {
  value = module.gateway.load_balancer_dns_name
}
