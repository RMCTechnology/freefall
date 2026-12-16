# Freefall regional infrastructure (Terraform skeleton)

A skeleton for per-region gateway deployments on AWS (ECS Fargate behind an
Application Load Balancer). Nothing in this repository applies infrastructure;
review, then run `terraform plan` yourself with your own credentials.

## Layout

| Path | Purpose |
|------|---------|
| `modules/regional_gateway` | One self-contained regional stack: VPC wiring inputs, ECS cluster/service, ALB with a TLS 1.3 policy, Secrets Manager references, KMS key, log group, security groups. |
| `envs/eu-central` | EU deployment, Frankfurt (`eu-central-1`), `FREEFALL_REGION=eu`. |
| `envs/eu-west` | EU deployment, Ireland (`eu-west-1`), `FREEFALL_REGION=eu`. |
| `envs/uk` | UK deployment, London (`eu-west-2`), `FREEFALL_REGION=uk`. |

Each environment is an independent root module with its own state. Use a
state backend located in the same jurisdiction (an S3 bucket in the same
region), configured with `-backend-config`.

## Data residency rules encoded here

- One provider per environment, pinned to a single region. There is no
  multi-region module call, no replication, no cross-region peering, and no
  global data stores. Do not add S3 replication, DynamoDB global tables,
  Aurora global databases, or cross-region KMS grants.
- The gateway runs with `FREEFALL_ENFORCE_REGION=true`; it rejects sessions
  whose workspace region differs from the gateway region.
- The ALB only accepts the `ELBSecurityPolicy-TLS13-1-3-2021-06` policy (TLS 1.3 only).
  Plain HTTP is redirected to HTTPS.
- Secrets are referenced by ARN from Secrets Manager (created and populated
  out of band in the same region); values never appear in Terraform variables or state.
- Session state (resume buffers) is in the gateway process; the target group uses
  stickiness. SQLite data lives on an encrypted EFS volume in the same region.
- Logs go to a regional CloudWatch log group with a retention limit; the gateway
  already drops content fields from logs.

## Usage

```sh
cd infra/terraform/envs/uk
cp terraform.tfvars.example terraform.tfvars   # fill in IDs; never put secrets here
terraform init -backend-config="bucket=<state-bucket-in-eu-west-2>" \
               -backend-config="key=freefall/uk.tfstate" -backend-config="region=eu-west-2"
terraform validate
terraform plan
```

Prerequisites per region: a VPC with two public and two private subnets, an ACM
certificate for the gateway hostname, and Secrets Manager secrets for the JWT
key and (optionally) operator and metrics tokens.
