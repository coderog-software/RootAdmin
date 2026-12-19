package provider

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type envVarResource struct{ c *client.Client }

func newEnvVarResource() resource.Resource { return &envVarResource{} }

type envVarModel struct {
	ID          types.String `tfsdk:"id"`
	ProjectID   types.String `tfsdk:"project_id"`
	Environment types.String `tfsdk:"environment"`
	Key         types.String `tfsdk:"key"`
	Value       types.String `tfsdk:"value"`
	Version     types.String `tfsdk:"version"`
}

func (r *envVarResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_env_var"
}

func (r *envVarResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	replace := []planmodifier.String{stringplanmodifier.RequiresReplace()}
	resp.Schema = schema.Schema{
		Description: "One environment variable of a project. The panel stores it encrypted and never returns it; " +
			"if someone changes it in the panel, the next plan puts the configured value back. " +
			"Write ${secret:NAME} to use a secret from the vault instead of a value in your configuration.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:      true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"project_id": schema.StringAttribute{Required: true, PlanModifiers: replace},
			"environment": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString("production"),
				PlanModifiers: replace,
				Validators:    []validator.String{oneOf("production", "preview")},
			},
			"key":   schema.StringAttribute{Required: true, PlanModifiers: replace},
			"value": schema.StringAttribute{Required: true, Sensitive: true},
			"version": schema.StringAttribute{
				Computed:    true,
				Description: "When the panel last changed the value.",
			},
		},
	}
}

func (r *envVarResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

// ImportState takes <project id>/<environment>/<KEY>. The value is unknown
// after an import, so the first apply writes the configured value.
func (r *envVarResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parts := strings.Split(req.ID, "/")
	if len(parts) != 3 || parts[0] == "" || parts[2] == "" {
		resp.Diagnostics.AddError("Bad import id", "Use <project id>/<production|preview>/<KEY>.")
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, envVarModel{
		ID: types.StringValue(req.ID), ProjectID: types.StringValue(parts[0]),
		Environment: types.StringValue(parts[1]), Key: types.StringValue(parts[2]),
		Value: types.StringValue(""), Version: types.StringNull(),
	})...)
}

func (r *envVarResource) set(ctx context.Context, m *envVarModel) error {
	err := r.c.Run(ctx, "project.env.set", map[string]any{
		"projectId":   m.ProjectID.ValueString(),
		"environment": m.Environment.ValueString(),
		"key":         m.Key.ValueString(),
		"value":       m.Value.ValueString(),
	}, nil)
	if err != nil {
		return err
	}
	m.ID = types.StringValue(fmt.Sprintf("%s/%s/%s", m.ProjectID.ValueString(), m.Environment.ValueString(), m.Key.ValueString()))
	entry, err := r.find(ctx, m)
	if err != nil {
		return err
	}
	if entry == nil {
		return fmt.Errorf("the panel did not keep %s", m.Key.ValueString())
	}
	m.Version = types.StringValue(entry.Version)
	return nil
}

// find returns the variable's entry, or nil when it (or its project) is gone.
func (r *envVarResource) find(ctx context.Context, m *envVarModel) (*client.EnvEntry, error) {
	var p client.Project
	if err := r.c.Get(ctx, "/projects/"+m.ProjectID.ValueString(), &p); err != nil {
		if errors.Is(err, client.ErrNotFound) {
			return nil, nil
		}
		return nil, err
	}
	for i := range p.Env {
		if p.Env[i].Key == m.Key.ValueString() && p.Env[i].Environment == m.Environment.ValueString() {
			return &p.Env[i], nil
		}
	}
	return nil, nil
}

func (r *envVarResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan envVarModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.set(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not set variable", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *envVarResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state envVarModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	entry, err := r.find(ctx, &state)
	if err != nil {
		resp.Diagnostics.AddError("Could not read variable", err.Error())
		return
	}
	if entry == nil {
		resp.State.RemoveResource(ctx)
		return
	}
	if !state.Version.IsNull() && state.Version.ValueString() != entry.Version {
		// Changed outside Terraform: forget the value so the plan restores it.
		state.Value = types.StringValue("")
	}
	state.Version = types.StringValue(entry.Version)
	resp.Diagnostics.Append(resp.State.Set(ctx, state)...)
}

func (r *envVarResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan envVarModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.set(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not set variable", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *envVarResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state envVarModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	err := r.c.Run(ctx, "project.env.unset", map[string]any{
		"projectId":   state.ProjectID.ValueString(),
		"environment": state.Environment.ValueString(),
		"key":         state.Key.ValueString(),
	}, nil)
	if err != nil {
		resp.Diagnostics.AddError("Could not remove variable", err.Error())
	}
}
