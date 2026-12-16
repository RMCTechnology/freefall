output "load_balancer_dns_name" {
  description = "Point the gateway hostname (CNAME/ALIAS) here."
  value       = aws_lb.this.dns_name
}

output "cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "data_kms_key_arn" {
  value = aws_kms_key.data.arn
}
