package provider

import (
	"context"
	"errors"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type projectResource struct{ c *client.Client }

func newProjectResource() resource.Resource { return &projectResource{} }

type projectModel struct {
	ID               types.String  `tfsdk:"id"`
	Slug             types.String  `tfsdk:"slug"`
	Name             types.String  `tfsdk:"name"`
	RepoURL          types.String  `tfsdk:"repo_url"`
	Branch           types.String  `tfsdk:"branch"`
	ServerID         types.String  `tfsdk:"server_id"`
	RootDir          types.String  `tfsdk:"root_dir"`
	GitToken         types.String  `tfsdk:"git_token"`
	CustomerID       types.String  `tfsdk:"customer_id"`
	ProductionDomain types.String  `tfsdk:"production_domain"`
	PreviewDomain    types.String  `tfsdk:"preview_domain"`
	ContainerPort    types.Int64   `tfsdk:"container_port"`
	AutoDeploy       types.Bool    `tfsdk:"auto_deploy"`
	HealthPath       types.String  `tfsdk:"health_path"`
	MemoryMb         types.Int64   `tfsdk:"memory_mb"`
	Cpus             types.Float64 `tfsdk:"cpus"`
	Replicas         types.Int64   `tfsdk:"replicas"`
}

func (r *projectResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_project"
}

func (r *projectResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	replace := []planmodifier.String{stringplanmodifier.RequiresReplace()}
	resp.Schema = schema.Schema{
		Description: "A project: a Git repository and branch built and deployed on a server. " +
			"Builds and deploys still run from pushes or the panel; this resource manages the project's settings.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:      true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"slug": schema.StringAttribute{
				Computed:      true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name":      schema.StringAttribute{Required: true, PlanModifiers: replace},
			"repo_url":  schema.StringAttribute{Required: true, PlanModifiers: replace, Description: "https Git URL."},
			"branch":    schema.StringAttribute{Required: true, PlanModifiers: replace},
			"server_id": schema.StringAttribute{Required: true, PlanModifiers: replace, Description: "Server that builds the project."},
			"root_dir": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString(""),
				PlanModifiers: replace,
			},
			"git_token": schema.StringAttribute{
				Optional: true, Sensitive: true, PlanModifiers: replace,
				Description: "Read-only token for a private repository. Stored encrypted by the panel and never read back.",
			},
			"customer_id":       schema.StringAttribute{Optional: true, Description: "Hosting customer that owns the project."},
			"production_domain": schema.StringAttribute{Optional: true},
			"preview_domain":    schema.StringAttribute{Optional: true, Description: "Wildcard base for branch previews."},
			"container_port":    schema.Int64Attribute{Optional: true},
			"auto_deploy": schema.BoolAttribute{
				Optional: true, Computed: true,
				PlanModifiers: []planmodifier.Bool{boolplanmodifier.UseStateForUnknown()},
				Description:   "Build and deploy on every push to the branch.",
			},
			"health_path": schema.StringAttribute{Optional: true},
			"memory_mb":   schema.Int64Attribute{Optional: true},
			"cpus":        schema.Float64Attribute{Optional: true},
			"replicas": schema.Int64Attribute{
				Optional: true, Computed: true,
				PlanModifiers: []planmodifier.Int64{int64planmodifier.UseStateForUnknown()},
				Description:   "Copies of the production container on its server (1-10).",
			},
		},
	}
}

func (r *projectResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (r *projectResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

// configureInput holds every project.configure field; null clears it.
func configureInput(id string, m projectModel) map[string]any {
	in := map[string]any{
		"projectId":        id,
		"productionDomain": strPtr(m.ProductionDomain),
		"previewDomain":    strPtr(m.PreviewDomain),
		"healthPath":       strPtr(m.HealthPath),
		"containerPort":    nil,
		"memoryMb":         nil,
		"cpus":             nil,
	}
	if !m.ContainerPort.IsNull() && !m.ContainerPort.IsUnknown() {
		in["containerPort"] = m.ContainerPort.ValueInt64()
	}
	if !m.MemoryMb.IsNull() && !m.MemoryMb.IsUnknown() {
		in["memoryMb"] = m.MemoryMb.ValueInt64()
	}
	if !m.Cpus.IsNull() && !m.Cpus.IsUnknown() {
		in["cpus"] = m.Cpus.ValueFloat64()
	}
	if !m.AutoDeploy.IsNull() && !m.AutoDeploy.IsUnknown() {
		in["autoDeploy"] = m.AutoDeploy.ValueBool()
	}
	return in
}

func (r *projectResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan projectModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	in := map[string]any{
		"name":     plan.Name.ValueString(),
		"repoUrl":  plan.RepoURL.ValueString(),
		"branch":   plan.Branch.ValueString(),
		"serverId": plan.ServerID.ValueString(),
	}
	if v := plan.RootDir.ValueString(); v != "" {
		in["rootDir"] = v
	}
	if v := strPtr(plan.GitToken); v != nil {
		in["gitToken"] = v
	}
	if v := strPtr(plan.CustomerID); v != nil {
		in["customerId"] = v
	}
	var created struct {
		ProjectID string `json:"projectId"`
	}
	if err := r.c.Run(ctx, "project.create", in, &created); err != nil {
		resp.Diagnostics.AddError("Could not create project", err.Error())
		return
	}
	// Save the id first so a failure below leaves a tracked (tainted) project.
	plan.ID = types.StringValue(created.ProjectID)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), plan.ID)...)

	if err := r.c.Run(ctx, "project.configure", configureInput(created.ProjectID, plan), nil); err != nil {
		resp.Diagnostics.AddError("Could not configure project", err.Error())
		return
	}
	if !plan.Replicas.IsNull() && !plan.Replicas.IsUnknown() && plan.Replicas.ValueInt64() != 1 {
		if err := r.c.Run(ctx, "project.scale", map[string]any{
			"projectId": created.ProjectID, "replicas": plan.Replicas.ValueInt64(),
		}, nil); err != nil {
			resp.Diagnostics.AddError("Could not scale project", err.Error())
			return
		}
	}
	r.readInto(ctx, &plan, &resp.Diagnostics)
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

// readInto refreshes m from the panel. Returns false when the project is gone.
func (r *projectResource) readInto(ctx context.Context, m *projectModel, diags interface {
	AddError(string, string)
}) bool {
	var p client.Project
	if err := r.c.Get(ctx, "/projects/"+m.ID.ValueString(), &p); err != nil {
		if errors.Is(err, client.ErrNotFound) {
			return false
		}
		diags.AddError("Could not read project", err.Error())
		return true
	}
	m.Slug = types.StringValue(p.Slug)
	m.Name = keepIfSame(m.Name, &p.Name)
	m.RepoURL = keepIfSame(m.RepoURL, &p.RepoURL)
	m.Branch = types.StringValue(p.Branch)
	m.ServerID = types.StringValue(p.ServerID)
	m.RootDir = types.StringValue(p.RootDir)
	m.CustomerID = optString(p.CustomerID)
	m.ProductionDomain = keepIfSame(m.ProductionDomain, p.ProductionDomain)
	m.PreviewDomain = keepIfSame(m.PreviewDomain, p.PreviewDomain)
	m.ContainerPort = optInt(p.ContainerPort)
	m.AutoDeploy = types.BoolValue(p.AutoDeploy)
	m.HealthPath = optString(p.HealthPath)
	m.MemoryMb = optInt(p.MemoryMb)
	m.Cpus = optFloat(p.Cpus)
	m.Replicas = types.Int64Value(p.Replicas)
	// The token is write-only. If someone removed it in the panel, show that.
	if !p.HasGitToken {
		m.GitToken = types.StringNull()
	}
	return true
}

func (r *projectResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state projectModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if !r.readInto(ctx, &state, &resp.Diagnostics) {
		resp.State.RemoveResource(ctx)
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, state)...)
}

func (r *projectResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state projectModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := state.ID.ValueString()
	plan.ID = state.ID
	if !plan.CustomerID.Equal(state.CustomerID) {
		if err := r.c.Run(ctx, "project.customer.set", map[string]any{
			"projectId": id, "customerId": strPtr(plan.CustomerID),
		}, nil); err != nil {
			resp.Diagnostics.AddError("Could not change the project's customer", err.Error())
			return
		}
	}
	if err := r.c.Run(ctx, "project.configure", configureInput(id, plan), nil); err != nil {
		resp.Diagnostics.AddError("Could not configure project", err.Error())
		return
	}
	if !plan.Replicas.IsUnknown() && !plan.Replicas.IsNull() && !plan.Replicas.Equal(state.Replicas) {
		if err := r.c.Run(ctx, "project.scale", map[string]any{
			"projectId": id, "replicas": plan.Replicas.ValueInt64(),
		}, nil); err != nil {
			resp.Diagnostics.AddError("Could not scale project", err.Error())
			return
		}
	}
	r.readInto(ctx, &plan, &resp.Diagnostics)
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *projectResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state projectModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.c.Run(ctx, "project.delete", map[string]any{"projectId": state.ID.ValueString()}, nil); err != nil {
		resp.Diagnostics.AddError("Could not delete project", err.Error())
	}
}
