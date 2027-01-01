import { aws, awsJson, demoStackName } from "./awsCli";

const retireLegacyBuild = async (): Promise<void> => {
  const stackName = demoStackName();
  const resources = await awsJson<{
    StackResourceSummaries: {
      LogicalResourceId: string;
      PhysicalResourceId?: string;
      ResourceStatus: string;
    }[];
  }>([
    "cloudformation",
    "list-stack-resources",
    "--stack-name",
    stackName,
  ]).catch((error: unknown) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "stderr" in error &&
      typeof error.stderr === "string" &&
      /\(ValidationError\).*Stack with id .* does not exist/m.test(error.stderr)
    )
      return undefined;
    throw error;
  });
  if (!resources) return;
  const { StackResourceSummaries } = resources;
  const resource = (id: string) =>
    StackResourceSummaries.find(
      (item) =>
        item.LogicalResourceId === id &&
        item.ResourceStatus !== "DELETE_COMPLETE",
    )?.PhysicalResourceId;
  const pipeline = resource("APIBuildPipelinePipeline");
  if (pipeline) {
    const { pipelineExecutionSummaries } = await awsJson<{
      pipelineExecutionSummaries: {
        pipelineExecutionId: string;
        status: string;
      }[];
    }>([
      "codepipeline",
      "list-pipeline-executions",
      "--pipeline-name",
      pipeline,
    ]);
    for (const { pipelineExecutionId, status } of pipelineExecutionSummaries) {
      if (status !== "InProgress") continue;
      await aws([
        "codepipeline",
        "stop-pipeline-execution",
        "--pipeline-name",
        pipeline,
        "--pipeline-execution-id",
        pipelineExecutionId,
        "--abandon",
        "--reason",
        "Moving Voltra demo deployment to GitHub Actions",
      ]);
    }
  }
  const bucket = resource("APIBuildPipelinePipelineBucket");
  if (bucket)
    await aws(
      ["s3", "rm", `s3://${bucket}/`, "--recursive", "--only-show-errors"],
      {
        timeout: 300_000,
      },
    );
};

await retireLegacyBuild();
